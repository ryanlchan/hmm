#!/usr/bin/env node
// Simple HTTP server that serves static files and accepts feedback POSTs.
// Usage: node server.js <dir> <port> <feedback-file>

const http = require('http');
const fs = require('fs');
const path = require('path');

const dir = process.argv[2] || '.';
const port = parseInt(process.argv[3] || '8723', 10);
const feedbackFile = process.argv[4] || path.join(dir, '.hmm_feedback.md');

const MIME = {
  '.html': 'text/html',
  '.js': 'application/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.txt': 'text/plain',
};

const server = http.createServer((req, res) => {
  // CORS headers for all responses
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return;
  }

  // POST /feedback — write feedback markdown to file
  if (req.method === 'POST' && req.url === '/feedback') {
    let body = '';
    req.on('data', chunk => body += chunk);
    req.on('end', () => {
      try {
        const { markdown } = JSON.parse(body);
        if (!markdown || typeof markdown !== 'string') {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'markdown field is required' }));
          return;
        }
        fs.writeFileSync(feedbackFile, markdown, 'utf-8');
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: true, file: feedbackFile }));
      } catch {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Invalid JSON' }));
      }
    });
    return;
  }

  // GET — serve static files
  const urlPath = req.url.split('?')[0];
  const filePath = path.join(dir, urlPath === '/' ? 'index.html' : urlPath);
  const ext = path.extname(filePath);

  fs.readFile(filePath, (err, data) => {
    if (err) {
      res.writeHead(404);
      res.end('Not found');
      return;
    }
    res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
    res.end(data);
  });
});

server.listen(port, () => {
  // Silent startup — serve.sh handles user-facing output
});
