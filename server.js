
const express = require('express');
const http = require('http');
const path = require('path');
const { Server } = require('socket.io');

const app = express();
const server = http.createServer(app);

const PAIR_CODE = process.env.PAIR_CODE;

if (!PAIR_CODE || PAIR_CODE.length < 8) {
    console.error('PAIR_CODE environment variable is required.');
    process.exit(1);
}

const io = new Server(server, {
    cors: {
        origin: true,
        methods: ['GET', 'POST']
    },
    pingInterval: 25000,
    pingTimeout: 20000
});

const PORT = process.env.PORT || 3000;

let desktopSocket = null;
const pendingRequests = new Map();
const approvedPairs = new Map();

// ফোনের ওয়েবসাইট দেখানো
app.get('/', (_req, res) => {
    res.sendFile(path.join(__dirname, 'index.html'));
});

// সার্ভার স্বাস্থ্য পরীক্ষা
app.get('/health', (_req, res) => {
    res.json({ status: 'ok' });
});

io.on('connection', (socket) => {

    // PC অথবা ফোন সংযোগ
    socket.on('register', ({ role, code } = {}) => {
        if (code !== PAIR_CODE) {
            socket.disconnect(true);
            return;
        }

        if (role === 'desktop') {
            if (desktopSocket && desktopSocket.connected) {
                desktopSocket.emit('desktop-replaced');
                desktopSocket.disconnect(true);
            }

            desktopSocket = socket;
            socket.data.role = 'desktop';
            socket.emit('registered', { ok: true });
            return;
        }

        if (role === 'phone') {
            socket.data.role = 'phone';
            socket.emit('registered', { ok: true });
            return;
        }

        socket.disconnect(true);
    });

    // ফোন থেকে স্ক্রিন শেয়ারের অনুরোধ
    socket.on('share-request', (details = {}) => {
        if (socket.data.role !== 'phone') return;

        if (!desktopSocket || !desktopSocket.connected) {
            socket.emit('request-status', {
                ok: false,
                message: 'PC app is offline.'
            });
            return;
        }

        const requestId = socket.id;

        pendingRequests.set(requestId, socket.id);

        desktopSocket.emit('incoming-share-request', {
            requestId,
            device: String(details.device || 'Phone').slice(0, 80)
        });

        socket.emit('request-status', {
            ok: true,
            message: 'Request sent to PC.'
        });
    });

    // PC থেকে অনুমতি গ্রহণ বা প্রত্যাখ্যান
    socket.on('share-request-response', ({ requestId, accepted } = {}) => {
        if (socket.data.role !== 'desktop') return;

        const phoneId = pendingRequests.get(requestId);

        if (!phoneId || !io.sockets.sockets.has(phoneId)) return;

        pendingRequests.delete(requestId);

        if (accepted === true) {
            approvedPairs.set(phoneId, socket.id);
            io.to(phoneId).emit('share-approved');
        } else {
            io.to(phoneId).emit('share-denied');
        }
    });

    // WebRTC সিগন্যাল আদান-প্রদান
    socket.on('webrtc-signal', ({ target, signal } = {}) => {
        if (!target || !signal) return;

        const phoneAllowed =
            socket.data.role === 'phone' &&
            approvedPairs.get(socket.id) === desktopSocket?.id;

        const desktopAllowed =
            socket.data.role === 'desktop' &&
            approvedPairs.get(target) === socket.id;

        if (!phoneAllowed && !desktopAllowed) return;

        const destination = io.sockets.sockets.get(target);

        if (destination) {
            destination.emit('webrtc-signal', {
                from: socket.id,
                signal
            });
        }
    });

    // শেয়ার বন্ধ করার অনুরোধ
    socket.on('share-stopped', () => {
        if (socket.data.role === 'desktop') {
            for (const [phoneId, desktopId] of approvedPairs) {
                if (desktopId === socket.id) {
                    io.to(phoneId).emit('share-stopped');
                    approvedPairs.delete(phoneId);
                }
            }
        }

        if (socket.data.role === 'phone') {
            const desktopId = approvedPairs.get(socket.id);

            if (desktopId) {
                io.to(desktopId).emit('phone-left');
            }

            approvedPairs.delete(socket.id);
        }
    });

    // সংযোগ বিচ্ছিন্ন হলে পরিষ্কার করা
    socket.on('disconnect', () => {
        if (desktopSocket === socket) {
            desktopSocket = null;

            for (const phoneId of approvedPairs.keys()) {
                io.to(phoneId).emit('share-stopped');
            }

            approvedPairs.clear();
            pendingRequests.clear();
        }

        pendingRequests.delete(socket.id);

        const desktopId = approvedPairs.get(socket.id);

        if (desktopId) {
            io.to(desktopId).emit('phone-left');
        }

        approvedPairs.delete(socket.id);
    });
});

server.listen(PORT, '0.0.0.0', () => {
    console.log(`PC LIVE SCREEN SHARE server running on port ${PORT}`);
});
