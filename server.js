const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: {
    origin: '*',
    methods: ['GET', 'POST']
  }
});

app.use(express.static(path.join(__dirname, 'public')));

// Persistent JSON storage for Nickname + PIN profiles & friends
const DATA_DIR = path.join(__dirname, 'data');
const DB_FILE = path.join(DATA_DIR, 'profiles.json');
fs.mkdirSync(DATA_DIR, { recursive: true });

function loadDb() {
  try {
    if (fs.existsSync(DB_FILE)) {
      const raw = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
      return {
        users: raw.users || {},
        ...raw
      };
    }
  } catch (err) {
    console.error('Failed to load DB:', err);
  }
  return { users: {} };
}

function saveDb() {
  try {
    fs.writeFileSync(DB_FILE, JSON.stringify({ users: db.users }, null, 2), 'utf8');
  } catch (err) {
    console.error('Failed to save DB:', err);
  }
}

const db = loadDb();
db.users = db.users || {};

function hashPin(pin) {
  return crypto.createHash('sha256').update(String(pin)).digest('hex');
}

function cleanNickname(raw) {
  return String(raw || '').trim().replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 20);
}

function cleanPin(raw) {
  return String(raw || '').trim().replace(/[^0-9]/g, '').slice(0, 8);
}

function cleanGroupName(raw) {
  return String(raw || '').trim().replace(/\s+/g, ' ').slice(0, 28);
}

// Runtime socket state for 1-on-1 chat
let waitingUsers = [];
const activePairs = new Map();
const blockedPairs = new Set();
const reportedLogs = [];
const socketToUser = new Map();
const userToSockets = new Map();

// Runtime state for joinable side groups
// groupId -> { id, name, createdBy, members: Set(socketId), messages: [] }
const groups = new Map();
const socketToGroup = new Map();

const BAD_PATTERNS = [
  /https?:\/\/\S+/gi,
  /www\.\S+/gi,
  /(\+?880|01)[3-9]\d{8}/g
];

function sanitizeMessage(text) {
  let cleaned = String(text || '').trim().slice(0, 1000);
  for (const pattern of BAD_PATTERNS) {
    cleaned = cleaned.replace(pattern, '[filtered]');
  }
  return cleaned;
}

function getUserKey(socketId) {
  return socketToUser.get(socketId) || `anon:${socketId}`;
}

function getDisplayName(socketId) {
  const nickKey = socketToUser.get(socketId);
  if (nickKey && db.users[nickKey]) {
    return db.users[nickKey].nickname;
  }
  return `Stranger-${socketId.slice(0, 4)}`;
}

function pairKey(a, b) {
  return [a, b].sort().join('::');
}

function removeFromQueue(socketId) {
  waitingUsers = waitingUsers.filter((id) => id !== socketId);
}

function leaveCurrentChat(socketId, notifyPartner = true) {
  const partnerId = activePairs.get(socketId);
  if (partnerId) {
    activePairs.delete(socketId);
    activePairs.delete(partnerId);
    if (notifyPartner) {
      io.to(partnerId).emit('partner-disconnected', {
        message: 'Stranger has disconnected. Click "Next" to find someone new.'
      });
    }
  }
}

function getGroupsSummary() {
  return Array.from(groups.values())
    .filter((g) => g.members.size > 0)
    .map((g) => ({
      id: g.id,
      name: g.name,
      createdBy: g.createdBy,
      memberCount: g.members.size
    }));
}

function broadcastGroupsList() {
  io.emit('groups-list', getGroupsSummary());
}

function leaveCurrentGroup(socketId) {
  const currentGroupId = socketToGroup.get(socketId);
  if (!currentGroupId) return;

  socketToGroup.delete(socketId);
  const group = groups.get(currentGroupId);
  if (!group) return;

  const displayName = getDisplayName(socketId);
  group.members.delete(socketId);
  socket.leave?.(currentGroupId);

  if (group.members.size === 0) {
    groups.delete(currentGroupId);
  } else {
    io.to(currentGroupId).emit('group-system', {
      groupId: group.id,
      text: `${displayName} left the group.`
    });
  }

  broadcastGroupsList();
}

function broadcastOnlineCount() {
  io.emit('online-count', io.engine.clientsCount);
}

function isUserOnline(lowerNick) {
  const set = userToSockets.get(lowerNick);
  return Boolean(set && set.size > 0);
}

function emitProfileUpdate(lowerNick) {
  const profile = db.users[lowerNick];
  if (!profile) return;
  const sockets = userToSockets.get(lowerNick);
  if (!sockets) return;

  const friendsList = (profile.friends || []).map((fKey) => {
    const fProfile = db.users[fKey];
    return {
      nickname: fProfile ? fProfile.nickname : fKey,
      online: isUserOnline(fKey)
    };
  });

  const requestsList = (profile.requests || []).map((rKey) => {
    const rProfile = db.users[rKey];
    return rProfile ? rProfile.nickname : rKey;
  });

  for (const sid of sockets) {
    io.to(sid).emit('profile-updated', {
      nickname: profile.nickname,
      friends: friendsList,
      requests: requestsList
    });
  }
}

function notifyFriendsPresence(lowerNick) {
  const profile = db.users[lowerNick];
  if (!profile || !Array.isArray(profile.friends)) return;
  for (const fKey of profile.friends) {
    emitProfileUpdate(fKey);
  }
}

function findMatch(socket) {
  removeFromQueue(socket.id);
  leaveCurrentChat(socket.id, true);

  const myKey = getUserKey(socket.id);
  let matchIndex = -1;

  for (let i = 0; i < waitingUsers.length; i++) {
    const candidateId = waitingUsers[i];
    if (candidateId === socket.id) continue;
    if (!io.sockets.sockets.get(candidateId)) continue;
    const candidateKey = getUserKey(candidateId);
    if (myKey === candidateKey) continue;
    if (blockedPairs.has(pairKey(myKey, candidateKey))) continue;
    matchIndex = i;
    break;
  }

  if (matchIndex !== -1) {
    const partnerId = waitingUsers.splice(matchIndex, 1)[0];
    activePairs.set(socket.id, partnerId);
    activePairs.set(partnerId, socket.id);

    const myProfile = socketToUser.get(socket.id) ? db.users[socketToUser.get(socket.id)] : null;
    const partnerProfile = socketToUser.get(partnerId) ? db.users[socketToUser.get(partnerId)] : null;

    io.to(socket.id).emit('matched', {
      message: 'Connected to a stranger! Say hi.',
      partnerNickname: partnerProfile ? partnerProfile.nickname : null
    });
    io.to(partnerId).emit('matched', {
      message: 'Connected to a stranger! Say hi.',
      partnerNickname: myProfile ? myProfile.nickname : null
    });
  } else {
    waitingUsers.push(socket.id);
    socket.emit('waiting', { message: 'Searching for a stranger...' });
  }
}

io.on('connection', (socket) => {
  broadcastOnlineCount();
  socket.emit('groups-list', getGroupsSummary());

  // Group events
  socket.on('create-group', (rawName) => {
    const name = cleanGroupName(rawName);
    if (name.length < 2) {
      return socket.emit('group-error', { message: 'Group name must be at least 2 characters.' });
    }

    leaveCurrentGroup(socket.id);

    const id = `grp_${crypto.randomBytes(3).toString('hex')}`;
    const creator = getDisplayName(socket.id);
    const group = {
      id,
      name,
      createdBy: creator,
      members: new Set([socket.id]),
      messages: []
    };

    groups.set(id, group);
    socketToGroup.set(socket.id, id);
    socket.join(id);

    socket.emit('group-joined', {
      groupId: group.id,
      name: group.name,
      memberCount: group.members.size,
      messages: group.messages
    });

    io.to(id).emit('group-system', {
      groupId: group.id,
      text: `${creator} created and joined "${group.name}".`
    });

    broadcastGroupsList();
  });

  socket.on('join-group', (groupId) => {
    const group = groups.get(String(groupId || ''));
    if (!group) {
      return socket.emit('group-error', { message: 'This group is no longer active.' });
    }

    leaveCurrentGroup(socket.id);

    group.members.add(socket.id);
    socketToGroup.set(socket.id, group.id);
    socket.join(group.id);

    const joiner = getDisplayName(socket.id);
    socket.emit('group-joined', {
      groupId: group.id,
      name: group.name,
      memberCount: group.members.size,
      messages: group.messages
    });

    io.to(group.id).emit('group-system', {
      groupId: group.id,
      text: `${joiner} joined the group.`
    });

    broadcastGroupsList();
  });

  socket.on('leave-group', () => {
    const currentGroupId = socketToGroup.get(socket.id);
    if (!currentGroupId) return;
    leaveCurrentGroup(socket.id);
    socket.emit('group-left');
  });

  socket.on('send-group-message', (rawText) => {
    const currentGroupId = socketToGroup.get(socket.id);
    if (!currentGroupId) return;
    const group = groups.get(currentGroupId);
    if (!group) return;

    const text = sanitizeMessage(rawText);
    if (!text) return;

    const msg = {
      id: crypto.randomBytes(4).toString('hex'),
      sender: getDisplayName(socket.id),
      senderSocketId: socket.id,
      text,
      timestamp: Date.now()
    };

    group.messages.push(msg);
    if (group.messages.length > 80) {
      group.messages.shift();
    }

    io.to(group.id).emit('group-message', {
      groupId: group.id,
      message: msg
    });
  });

  // Nickname + PIN Auth
  socket.on('auth-pin', ({ mode, nickname, pin }) => {
    const cleanNick = cleanNickname(nickname);
    const cleanPinVal = cleanPin(pin);

    if (cleanNick.length < 3) {
      return socket.emit('auth-error', { message: 'Nickname must be at least 3 letters/numbers.' });
    }
    if (cleanPinVal.length < 4) {
      return socket.emit('auth-error', { message: 'PIN must be at least 4 digits.' });
    }

    const lowerNick = cleanNick.toLowerCase();
    const pinDigest = hashPin(cleanPinVal);
    const existing = db.users[lowerNick];

    if (mode === 'register') {
      if (existing) {
        return socket.emit('auth-error', { message: 'This nickname is already taken. Try Login or another name.' });
      }
      db.users[lowerNick] = {
        nickname: cleanNick,
        pinHash: pinDigest,
        friends: [],
        requests: []
      };
      saveDb();
    } else if (mode === 'login') {
      if (!existing) {
        return socket.emit('auth-error', { message: 'Nickname not found. Please Register first.' });
      }
      if (existing.pinHash !== pinDigest) {
        return socket.emit('auth-error', { message: 'Incorrect PIN.' });
      }
      existing.friends = existing.friends || [];
      existing.requests = existing.requests || [];
    } else {
      return socket.emit('auth-error', { message: 'Invalid auth mode.' });
    }

    const prevKey = socketToUser.get(socket.id);
    if (prevKey && userToSockets.get(prevKey)) {
      userToSockets.get(prevKey).delete(socket.id);
    }

    socketToUser.set(socket.id, lowerNick);
    if (!userToSockets.has(lowerNick)) {
      userToSockets.set(lowerNick, new Set());
    }
    userToSockets.get(lowerNick).add(socket.id);

    socket.emit('auth-success', {
      nickname: db.users[lowerNick].nickname,
      message: mode === 'register' ? 'Profile created with PIN!' : 'Logged in successfully!'
    });

    emitProfileUpdate(lowerNick);
    notifyFriendsPresence(lowerNick);
  });

  socket.on('logout-pin', () => {
    const prevKey = socketToUser.get(socket.id);
    if (prevKey) {
      socketToUser.delete(socket.id);
      const set = userToSockets.get(prevKey);
      if (set) {
        set.delete(socket.id);
        if (set.size === 0) userToSockets.delete(prevKey);
      }
      notifyFriendsPresence(prevKey);
    }
    socket.emit('logged-out');
  });

  socket.on('send-friend-request', () => {
    const myKey = socketToUser.get(socket.id);
    if (!myKey) {
      return socket.emit('friend-notice', { message: 'Set a Nickname + PIN first to add friends.' });
    }
    const partnerId = activePairs.get(socket.id);
    if (!partnerId) {
      return socket.emit('friend-notice', { message: 'You are not connected to a stranger right now.' });
    }
    const partnerKey = socketToUser.get(partnerId);
    if (!partnerKey) {
      return socket.emit('friend-notice', { message: 'This stranger has not set a Nickname + PIN yet.' });
    }
    if (myKey === partnerKey) return;

    const myProfile = db.users[myKey];
    const partnerProfile = db.users[partnerKey];
    if (!myProfile || !partnerProfile) return;

    partnerProfile.friends = partnerProfile.friends || [];
    partnerProfile.requests = partnerProfile.requests || [];

    if (partnerProfile.friends.includes(myKey)) {
      return socket.emit('friend-notice', { message: `${partnerProfile.nickname} is already your friend.` });
    }
    if (partnerProfile.requests.includes(myKey)) {
      return socket.emit('friend-notice', { message: `Friend request already sent to ${partnerProfile.nickname}.` });
    }

    partnerProfile.requests.push(myKey);
    saveDb();

    socket.emit('friend-notice', { message: `Friend request sent to ${partnerProfile.nickname}!` });
    emitProfileUpdate(partnerKey);
  });

  socket.on('respond-friend-request', ({ requesterNickname, accept }) => {
    const myKey = socketToUser.get(socket.id);
    if (!myKey) return;
    const myProfile = db.users[myKey];
    if (!myProfile) return;

    const reqKey = String(requesterNickname || '').trim().toLowerCase();
    myProfile.requests = (myProfile.requests || []).filter((k) => k !== reqKey);
    myProfile.friends = myProfile.friends || [];

    const reqProfile = db.users[reqKey];
    if (accept && reqProfile) {
      reqProfile.friends = reqProfile.friends || [];
      if (!myProfile.friends.includes(reqKey)) myProfile.friends.push(reqKey);
      if (!reqProfile.friends.includes(myKey)) reqProfile.friends.push(myKey);
      saveDb();
      emitProfileUpdate(myKey);
      emitProfileUpdate(reqKey);
    } else {
      saveDb();
      emitProfileUpdate(myKey);
    }
  });

  socket.on('chat-with-friend', (friendNickname) => {
    const myKey = socketToUser.get(socket.id);
    if (!myKey) return;
    const myProfile = db.users[myKey];
    const fKey = String(friendNickname || '').trim().toLowerCase();

    if (!myProfile || !(myProfile.friends || []).includes(fKey)) {
      return socket.emit('friend-notice', { message: 'This user is not in your friend list.' });
    }

    const friendSockets = userToSockets.get(fKey);
    if (!friendSockets || friendSockets.size === 0) {
      return socket.emit('friend-notice', { message: `${friendNickname} is currently offline.` });
    }

    const targetSocketId = Array.from(friendSockets)[0];
    if (targetSocketId === socket.id) return;

    removeFromQueue(socket.id);
    removeFromQueue(targetSocketId);
    leaveCurrentChat(socket.id, true);
    leaveCurrentChat(targetSocketId, true);

    activePairs.set(socket.id, targetSocketId);
    activePairs.set(targetSocketId, socket.id);

    const fProfile = db.users[fKey];
    io.to(socket.id).emit('matched', {
      message: `Connected with friend ${fProfile ? fProfile.nickname : friendNickname}!`,
      partnerNickname: fProfile ? fProfile.nickname : friendNickname
    });
    io.to(targetSocketId).emit('matched', {
      message: `Connected with friend ${myProfile.nickname}!`,
      partnerNickname: myProfile.nickname
    });
  });

  socket.on('find-stranger', () => {
    findMatch(socket);
  });

  socket.on('send-message', (rawText) => {
    const partnerId = activePairs.get(socket.id);
    if (!partnerId) return;

    const text = sanitizeMessage(rawText);
    if (!text) return;

    const payload = {
      text,
      timestamp: Date.now()
    };

    io.to(partnerId).emit('receive-message', payload);
    socket.emit('message-sent', payload);
  });

  socket.on('typing', (isTyping) => {
    const partnerId = activePairs.get(socket.id);
    if (partnerId) {
      io.to(partnerId).emit('partner-typing', Boolean(isTyping));
    }
  });

  socket.on('stop-chat', () => {
    removeFromQueue(socket.id);
    leaveCurrentChat(socket.id, true);
    socket.emit('chat-stopped', { message: 'Chat ended. Press Start to chat again.' });
  });

  socket.on('report-user', (reason) => {
    const partnerId = activePairs.get(socket.id);
    if (!partnerId) return;

    blockedPairs.add(pairKey(getUserKey(socket.id), getUserKey(partnerId)));
    reportedLogs.push({
      reporter: getUserKey(socket.id),
      reported: getUserKey(partnerId),
      reason: String(reason || 'Inappropriate behavior').slice(0, 200),
      at: new Date().toISOString()
    });

    leaveCurrentChat(socket.id, true);
    socket.emit('reported', {
      message: 'User reported and blocked. Starting fresh...'
    });
  });

  socket.on('disconnect', () => {
    removeFromQueue(socket.id);
    leaveCurrentChat(socket.id, true);
    leaveCurrentGroup(socket.id);

    const prevKey = socketToUser.get(socket.id);
    if (prevKey) {
      socketToUser.delete(socket.id);
      const set = userToSockets.get(prevKey);
      if (set) {
        set.delete(socket.id);
        if (set.size === 0) userToSockets.delete(prevKey);
      }
      notifyFriendsPresence(prevKey);
    }

    broadcastOnlineCount();
  });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  console.log(`Stranger Meet server running on http://localhost:${PORT}`);
});
