require('dotenv').config();
const express = require('express');
const cors = require('cors');
const http = require('http');
const path = require('path');
const { WebSocketServer } = require('ws');
const connectDB = require('./config/db');
const gmaoRoutes = require('./routes/gmao.routes');

const app = express();
app.set('broadcast', null);

app.use(cors());
app.use(express.json());

// API
app.use('/api/gmao', gmaoRoutes);

app.get('/api/health', (req, res) => {
  res.json({ status: 'ok', service: 'teranga-gmao', timestamp: new Date().toISOString() });
});

// Fichiers statiques (frontend) à la racine "/"
app.use(express.static(path.join(__dirname, 'public')));

const PORT = process.env.PORT || 4000;

const server = http.createServer(app);

const wss = new WebSocketServer({ server });
const clients = new Set();

wss.on('connection', (ws) => {
  clients.add(ws);
  ws.on('close', () => clients.delete(ws));
  ws.on('error', () => clients.delete(ws));
});

const broadcast = (data) => {
  const payload = JSON.stringify(data);
  clients.forEach((client) => {
    if (client.readyState === 1) {
      client.send(payload);
    }
  });
};

app.set('broadcast', broadcast);

connectDB().then(() => {
  server.listen(PORT, () => {
    console.log(`[Teranga-GMAO] Serveur démarré sur http://localhost:${PORT}`);
  });
});
