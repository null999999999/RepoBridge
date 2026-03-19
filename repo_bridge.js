const http = require('http');
const { spawn, exec } = require('child_process');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const config = require('./config');

function resolvePath(p) {
  if (path.isAbsolute(p)) {
    return p;
  }
  return path.resolve(__dirname, p);
}

const clonePath = resolvePath(config.clonePath);

const sessions = {};
const sessionTimeout = 24 * 60 * 60 * 1000;

function generateToken() {
  return crypto.randomBytes(32).toString('hex');
}

function createSession() {
  const token = generateToken();
  sessions[token] = {
    created: Date.now()
  };
  saveSessions();
  return token;
}

function validateSession(token) {
  const session = sessions[token];
  if (!session) return false;
  if (Date.now() - session.created > sessionTimeout) {
    delete sessions[token];
    saveSessions();
    return false;
  }
  return true;
}

function deleteSession(token) {
  delete sessions[token];
  saveSessions();
}

function saveSessions() {
  try {
    fs.writeFileSync(path.join(__dirname, 'sessions.json'), JSON.stringify(sessions));
  } catch (e) {}
}

function loadSessions() {
  try {
    const data = fs.readFileSync(path.join(__dirname, 'sessions.json'), 'utf8');
    Object.assign(sessions, JSON.parse(data));
  } catch (e) {}
}

loadSessions();

let cloudflaredProcess = null;
let tunnelUrl = '';

function checkCloudflared() {
  return new Promise((resolve) => {
    fs.access(config.cloudflaredPath, fs.constants.X_OK, (err) => {
      if (err) {
        console.log('cloudflared not found, installing...');
        exec('wget ' + config.cloudflaredDownloadUrl + ' -O ' + config.cloudflaredPath, (error) => {
          if (error) {
            console.error('Failed to download cloudflared:', error.message);
            resolve(false);
            return;
          }
          exec('chmod +x ' + config.cloudflaredPath, (err) => {
            if (err) {
              console.error('Failed to make cloudflared executable:', err.message);
              resolve(false);
              return;
            }
            console.log('cloudflared installed successfully');
            resolve(true);
          });
        });
      } else {
        console.log('cloudflared already installed');
        resolve(true);
      }
    });
  });
}

function ensureClonePath() {
  if (!fs.existsSync(clonePath)) {
    fs.mkdirSync(clonePath, { recursive: true });
  }
}

function startCloudflared() {
  return new Promise((resolve, reject) => {
    if (cloudflaredProcess) {
      resolve(tunnelUrl);
      return;
    }

    cloudflaredProcess = spawn(config.cloudflaredPath, ['tunnel', '--url', `http://localhost:${config.port}`], {
      stdio: ['ignore', 'pipe', 'pipe']
    });

    let urlFound = false;

    cloudflaredProcess.stdout.on('data', (data) => {
      const output = data.toString();
      console.log(output);
      if (!urlFound && output.includes('https://')) {
        const match = output.match(/https:\/\/[^\s]+trycloudflare\.com/);
        if (match) {
          tunnelUrl = match[0];
          urlFound = true;
        }
      }
    });

    cloudflaredProcess.stderr.on('data', (data) => {
      const output = data.toString();
      console.log(output);
      if (!urlFound && output.includes('https://')) {
        const match = output.match(/https:\/\/[^\s]+trycloudflare\.com/);
        if (match) {
          tunnelUrl = match[0];
          urlFound = true;
        }
      }
    });

    cloudflaredProcess.on('close', (code) => {
      cloudflaredProcess = null;
      tunnelUrl = '';
      console.log(`cloudflared exited with code ${code}`);
    });

    const checkUrl = setInterval(() => {
      if (tunnelUrl) {
        clearInterval(checkUrl);
        resolve(tunnelUrl);
      }
    }, 500);

    setTimeout(() => {
      clearInterval(checkUrl);
      if (tunnelUrl) {
        resolve(tunnelUrl);
      } else {
        reject(new Error('Timeout waiting for tunnel URL'));
      }
    }, 30000);
  });
}

function stopCloudflared() {
  return new Promise((resolve) => {
    if (cloudflaredProcess) {
      cloudflaredProcess.kill();
      cloudflaredProcess = null;
      tunnelUrl = '';
    }
    resolve(true);
  });
}

function gitClone(repoUrl) {
  return new Promise((resolve, reject) => {
    const repoName = repoUrl.replace(/\.git$/, '').split('/').pop();
    const targetPath = path.join(clonePath, repoName);

    if (fs.existsSync(targetPath)) {
      reject(new Error('Repository already exists'));
      return;
    }

    const gitProcess = spawn('git', ['clone', repoUrl, targetPath], {
      stdio: 'inherit',
      shell: true
    });

    gitProcess.on('close', (code) => {
      if (code === 0) {
        const zipPath = path.join(clonePath, repoName + '.zip');
        const zipProcess = spawn('zip', ['-r', '-q', zipPath, repoName], {
          cwd: clonePath,
          stdio: 'inherit'
        });
        zipProcess.on('close', () => {
          const deleteRecursive = (p) => {
            if (fs.statSync(p).isDirectory()) {
              fs.readdirSync(p).forEach(child => deleteRecursive(path.join(p, child)));
              fs.rmdirSync(p);
            } else {
              fs.unlinkSync(p);
            }
          };
          deleteRecursive(targetPath);
          resolve({ success: true, path: targetPath, name: repoName });
        });
      } else {
        reject(new Error(`git clone failed with code ${code}`));
      }
    });

    gitProcess.on('error', (err) => {
      reject(err);
    });
  });
}

function listFiles() {
  return new Promise((resolve, reject) => {
    fs.readdir(clonePath, { withFileTypes: true }, (err, files) => {
      if (err) {
        reject(err);
        return;
      }
      const result = files
        .filter(f => f.name.endsWith('.zip'))
        .map(f => ({ name: f.name, type: 'zip', path: path.join(clonePath, f.name) }));
      resolve(result);
    });
  });
}

function deleteFile(filename) {
  return new Promise((resolve, reject) => {
    const filePath = path.join(clonePath, filename);
    if (!filePath.startsWith(clonePath)) {
      reject(new Error('Invalid path'));
      return;
    }

    try {
      if (fs.existsSync(filePath)) {
        fs.unlinkSync(filePath);
      }
      resolve(true);
    } catch (err) {
      reject(err);
    }
  });
}

function downloadFile(filename, res) {
  return new Promise((resolve, reject) => {
    const filePath = path.join(clonePath, filename);
    if (!filePath.startsWith(clonePath)) {
      reject(new Error('Invalid path'));
      return;
    }

    if (!fs.existsSync(filePath)) {
      reject(new Error('File not found'));
      return;
    }

    const stat = fs.statSync(filePath);
    const head = {
      'Content-Type': 'application/zip',
      'Content-Disposition': `attachment; filename="${filename}"`,
      'Content-Length': stat.size
    };
    res.writeHead(200, head);
    fs.createReadStream(filePath).pipe(res).on('close', () => resolve(true)).on('error', (err) => reject(err));
  });
}

function getControlPanel(isAuthenticated) {
  return `<!DOCTYPE html>
<html>
<head>
  <meta charset="UTF-8">
  <title>RepoBridge Control Panel</title>
  <style>
    body { font-family: Arial, sans-serif; max-width: 800px; margin: 50px auto; padding: 20px; }
    h1 { color: #333; }
    .section { margin: 20px 0; padding: 15px; border: 1px solid #ddd; border-radius: 5px; }
    input[type="text"], input[type="password"] { width: 100%; padding: 8px; margin: 5px 0; box-sizing: border-box; }
    button { padding: 10px 20px; margin: 5px; cursor: pointer; background: #007bff; color: white; border: none; border-radius: 3px; }
    button:hover { background: #0056b3; }
    button.stop { background: #dc3545; }
    button.stop:hover { background: #c82333; }
    #tunnelUrl { font-size: 18px; color: #28a745; font-weight: bold; }
    #status { margin: 10px 0; padding: 10px; border-radius: 3px; }
    .success { background: #d4edda; color: #155724; }
    .error { background: #f8d7da; color: #721c24; }
    .file-list { list-style: none; padding: 0; }
    .file-list li { padding: 8px; border-bottom: 1px solid #eee; display: flex; justify-content: space-between; align-items: center; }
    .file-list li:last-child { border-bottom: none; }
    .btn-small { padding: 5px 10px; font-size: 12px; margin: 0 2px; }
  </style>
</head>
<body>
  <h1>RepoBridge Control Panel</h1>
  ${isAuthenticated ? `
  <div class="section">
    <h2>Authentication</h2>
    <p>Logged in | <a href="/logout">Logout</a></p>
  </div>
  ` : `
  <div class="section">
    <h2>Authentication</h2>
    <form method="post" action="/login">
      <input type="password" name="password" placeholder="Enter password" required>
      <button type="submit">Login</button>
    </form>
  </div>
  `}

  ${isAuthenticated ? `
  <div class="section">
    <h2>Cloudflared Tunnel</h2>
    <p>Status: <span id="status">${cloudflaredProcess ? 'Running' : 'Stopped'}</span></p>
    <button onclick="startTunnel()">Start Tunnel</button>
    <button class="stop" onclick="stopTunnel()">Stop Tunnel</button>
    <button onclick="window.open('/metrics', '_blank')">View Status</button>
    <p>Tunnel URL: <span id="tunnelUrl">${tunnelUrl || 'Not started'}</span></p>
  </div>

  <div class="section">
    <h2>Git Clone</h2>
    <input type="text" id="repoUrl" placeholder="https://github.com/user/repo.git">
    <button onclick="cloneRepo()">Clone Repository</button>
  </div>

  <div class="section">
    <h2>Files</h2>
    <ul class="file-list" id="fileList"></ul>
  </div>
  ` : '<p>Please login to access control panel</p>'}

  <script>
    let startingTunnel = false;

    function startTunnel() {
      if (startingTunnel) return;
      const btn = document.querySelector('#status + button');
      if (btn) {
        btn.textContent = 'Starting...';
        btn.disabled = true;
      }
      startingTunnel = true;
      document.getElementById('tunnelUrl').textContent = 'wait...';
      document.getElementById('status').textContent = 'Starting';

      fetch('/start-tunnel', { method: 'POST' })
        .then(r => r.json())
        .then(d => {
          startingTunnel = false;
          if (btn) {
            btn.textContent = 'Start Tunnel';
            btn.disabled = false;
          }
          if (d.url) {
            document.getElementById('tunnelUrl').textContent = d.url;
            document.getElementById('status').textContent = 'Running';
            showMsg('Tunnel started', 'success');
          } else {
            document.getElementById('tunnelUrl').textContent = 'retry';
            document.getElementById('status').textContent = 'Failed';
            showMsg(d.error || 'Failed to start tunnel', 'error');
          }
        })
        .catch(() => {
          startingTunnel = false;
          if (btn) {
            btn.textContent = 'Start Tunnel';
            btn.disabled = false;
          }
          document.getElementById('tunnelUrl').textContent = 'retry';
          document.getElementById('status').textContent = 'Failed';
        });
    }

    function stopTunnel() {
      fetch('/stop-tunnel', { method: 'POST' })
        .then(r => r.json())
        .then(d => {
          document.getElementById('tunnelUrl').textContent = 'Not started';
          document.getElementById('status').textContent = 'Stopped';
          showMsg('Tunnel stopped', 'success');
        });
    }

    let cloning = false;

    function cloneRepo() {
      if (cloning) return;
      const url = document.getElementById('repoUrl').value;
      if (!url) return showMsg('Please enter repository URL', 'error');

      cloning = true;
      const btn = document.querySelector('#repoUrl + button');
      btn.textContent = 'Cloning and packing...';
      btn.disabled = true;

      fetch('/clone', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url })
      })
        .then(r => r.json())
        .then(d => {
          cloning = false;
          btn.textContent = 'Clone Repository';
          btn.disabled = false;
          if (d.success) {
            showMsg('Cloned successfully: ' + d.name, 'success');
            loadFiles();
            document.getElementById('repoUrl').value = '';
          } else {
            showMsg(d.error || 'Failed to clone', 'error');
          }
        })
        .catch(() => {
          cloning = false;
          btn.textContent = 'Clone Repository';
          btn.disabled = false;
          showMsg('Failed to clone', 'error');
        });
    }

    function loadFiles() {
      fetch('/files')
        .then(r => r.json())
        .then(files => {
          const list = document.getElementById('fileList');
          list.innerHTML = files.map(f => '<li>' + f.name + '<div><button class="btn-small" onclick="downloadFile(\\'' + f.name + '\\')">Download</button><button class="btn-small stop" onclick="deleteFile(\\'' + f.name + '\\')">Delete</button></div></li>').join('');
        });
    }

    function downloadFile(name) {
      window.location.href = '/download/' + name;
    }

    function deleteFile(name) {
      if (!confirm('Delete ' + name + '?')) return;
      fetch('/delete/' + name, { method: 'DELETE' })
        .then(r => r.json())
        .then(d => {
          if (d.success) {
            showMsg('Deleted successfully', 'success');
            loadFiles();
          } else {
            showMsg(d.error || 'Failed to delete', 'error');
          }
        });
    }

    function showMsg(msg, type) {
      const div = document.createElement('div');
      div.className = type;
      div.textContent = msg;
      document.body.appendChild(div);
      setTimeout(() => div.remove(), 3000);
    }

    ${isAuthenticated ? 'loadFiles();' : ''}
  </script>
</body>
</html>`;
}

const server = http.createServer(async (req, res) => {
  const url = req.url.split('?')[0];

  if (req.method === 'POST' && url === '/login') {
    let body = '';
    req.on('data', chunk => body += chunk);
    req.on('end', () => {
      const params = new URLSearchParams(body);
      const password = params.get('password');
      if (password === config.password) {
        const token = createSession();
        res.writeHead(302, { 'Location': '/', 'Set-Cookie': 'token=' + token + '; Path=/; HttpOnly' });
      } else {
        res.writeHead(302, { 'Location': '/?error=invalid' });
      }
      res.end();
    });
    return;
  }

  if (req.method === 'POST' && url === '/logout') {
    const cookie = req.headers.cookie || '';
    const match = cookie.match(/token=([^;]+)/);
    if (match) {
      deleteSession(match[1]);
    }
    res.writeHead(302, { 'Location': '/', 'Set-Cookie': 'token=; Path=/; HttpOnly; Max-Age=0' });
    res.end();
    return;
  }

  if (req.method === 'GET' && url === '/logout') {
    const cookie = req.headers.cookie || '';
    const match = cookie.match(/token=([^;]+)/);
    if (match) {
      deleteSession(match[1]);
    }
    res.writeHead(302, { 'Location': '/', 'Set-Cookie': 'token=; Path=/; HttpOnly; Max-Age=0' });
    res.end();
    return;
  }

  function getSessionFromCookie(cookieHeader) {
    if (!cookieHeader) return null;
    const match = cookieHeader.match(/token=([^;]+)/);
    if (!match) return null;
    return validateSession(match[1]) ? match[1] : null;
  }

  const sessionToken = getSessionFromCookie(req.headers.cookie);

  if (!sessionToken) {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(getControlPanel(false));
    return;
  }

  if (req.method === 'GET' && url === '/') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(getControlPanel(true));
    return;
  }

  if (req.method === 'GET' && url === '/auth-status') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ authenticated: !!sessionToken }));
    return;
  }

  if (req.method === 'GET' && url === '/files') {
    if (!sessionToken) {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Unauthorized' }));
      return;
    }
    try {
      const files = await listFiles();
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(files));
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: err.message }));
    }
    return;
  }

  if (req.method === 'POST' && url === '/start-tunnel') {
    if (!sessionToken) {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Unauthorized' }));
      return;
    }
    try {
      const url = await startCloudflared();
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ url }));
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: err.message }));
    }
    return;
  }

  if (req.method === 'POST' && url === '/stop-tunnel') {
    if (!sessionToken) {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Unauthorized' }));
      return;
    }
    await stopCloudflared();
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ success: true }));
    return;
  }

  if (req.method === 'POST' && url === '/clone') {
    if (!sessionToken) {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Unauthorized' }));
      return;
    }
    let body = '';
    req.on('data', chunk => body += chunk);
    req.on('end', async () => {
      try {
        const { url } = JSON.parse(body);
        const result = await gitClone(url);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(result));
      } catch (err) {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: err.message }));
      }
    });
    return;
  }

  if (req.method === 'DELETE' && url.startsWith('/delete/')) {
    if (!sessionToken) {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Unauthorized' }));
      return;
    }
    const filename = decodeURIComponent(url.slice(8));
    try {
      await deleteFile(filename);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: true }));
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: err.message }));
    }
    return;
  }

  if (req.method === 'GET' && url.startsWith('/download/')) {
    if (!sessionToken) {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Unauthorized' }));
      return;
    }
    const filename = decodeURIComponent(url.slice(10));
    try {
      await downloadFile(filename, res);
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: err.message }));
    }
    return;
  }

  if (req.method === 'GET' && url === '/metrics') {
    if (!sessionToken) {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Unauthorized' }));
      return;
    }
    if (!cloudflaredProcess) {
      res.writeHead(503, { 'Content-Type': 'text/plain' });
      res.end('Tunnel not running');
      return;
    }
    const http = require('http');
    const metricsReq = http.request({
      hostname: '127.0.0.1',
      port: config.cloudflaredPort,
      path: '/metrics',
      method: 'GET'
    }, (metricsRes) => {
      res.writeHead(metricsRes.statusCode, { 'Content-Type': 'text/plain' });
      metricsRes.pipe(res);
    });
    metricsReq.on('error', () => {
      res.writeHead(503, { 'Content-Type': 'text/plain' });
      res.end('Cannot connect to cloudflared metrics');
    });
    metricsReq.end();
    return;
  }

  res.writeHead(404);
  res.end('Not Found');
});

async function main() {
  await checkCloudflared();
  ensureClonePath();

  server.listen(config.port, () => {
    console.log(`RepoBridge server running on port ${config.port}`);
    console.log(`Clone path: ${clonePath}`);
  });
}

main();
