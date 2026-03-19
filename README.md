# RepoBridge

A Linux-based tool that provides an HTTP control panel to manage Cloudflare tunnels and git clone operations on your VPS.

## Features

- HTTP control panel with password authentication
- Start/stop Cloudflare tunnels (cloudflared)
- Clone GitHub repositories to your VPS
- Download and delete cloned repositories
- Automatic cloudflared installation
- Session persistence with SQLite

## Requirements

- Linux server
- Node.js (v14+)
- git
- wget
- zip

## Installation

1. Clone the project from GitHub to your Linux server:

```bash
git clone https://github.com/null999999999/RepoBridge.git
cd RepoBridge
```

2. Install dependencies:

```bash
# Ubuntu/Debian
apt update
apt install -y nodejs npm zip

# CentOS/RHEL
yum install -y nodejs npm zip
```

3. Configure the password in `config.js`:

```javascript
const path = require('path');

module.exports = {
  port: 8888,
  password: 'your_secure_password_here',
  clonePath: path.join(__dirname, 'repos'),
  cloudflaredPath: '/usr/local/bin/cloudflared',
  cloudflaredDownloadUrl: 'https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-amd64',
  cloudflaredPort: 20241
};
```

## Usage

Start the server:

```bash
node repo_bridge.js
```

The server will:
1. Check if cloudflared is installed, download if not
2. Create the clone directory if it doesn't exist
3. Load existing sessions from JSON file
4. Start HTTP server on port 8888

Access the control panel in your browser:

```
http://your_server_ip:8888
```

Login with the password configured in `config.js`.

## Control Panel Features

### Cloudflared Tunnel
- **Start Tunnel**: Creates a Cloudflare tunnel to your local server
- **Stop Tunnel**: Stops the running tunnel
- **Tunnel URL**: Displays the public URL (e.g., `https://xxxx.trycloudflare.com`)

### Git Clone
- Enter a GitHub repository URL
- Click "Clone Repository" to clone and automatically zip the repository

### File Management
- View all cloned repositories
- Download repositories as zip files
- Delete repositories

## Default Configuration

| Setting | Default Value |
|---------|---------------|
| Port | 8888 |
| Clone Path | `repos/` (relative to project root) |
| Cloudflared Path | /usr/local/bin/cloudflared |
| Session Timeout | 24 hours |

## Security Notes

- Change the default password in `config.js`
- The control panel requires authentication
- File operations are restricted to the configured clone path
- Sessions are stored in JSON file (`sessions.json`)
