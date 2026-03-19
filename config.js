const path = require('path');

module.exports = {
  port: 8888,
  password: '********',
  clonePath: path.join(__dirname, 'repos'),
  cloudflaredPath: '/usr/local/bin/cloudflared',
  cloudflaredDownloadUrl: 'https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-amd64',
  cloudflaredPort: 20241
};
