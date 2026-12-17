const socket = io();

const welcomeScreen = document.getElementById('welcomeScreen');
const chatScreen = document.getElementById('chatScreen');
const agreeTerms = document.getElementById('agreeTerms');
const startBtn = document.getElementById('startBtn');
const themeToggle = document.getElementById('themeToggle');
const onlineCount = document.getElementById('onlineCount');

const friendsToggleBtn = document.getElementById('friendsToggleBtn');
const friendsPanel = document.getElementById('friendsPanel');
const closeFriendsBtn = document.getElementById('closeFriendsBtn');
const authBox = document.getElementById('authBox');
const loggedInBox = document.getElementById('loggedInBox');
const nickInput = document.getElementById('nickInput');
const pinInput = document.getElementById('pinInput');
const registerBtn = document.getElementById('registerBtn');
const loginBtn = document.getElementById('loginBtn');
const logoutBtn = document.getElementById('logoutBtn');
const authMessage = document.getElementById('authMessage');
const currentUserBadge = document.getElementById('currentUserBadge');
const requestsList = document.getElementById('requestsList');
const friendsList = document.getElementById('friendsList');

const statusBar = document.getElementById('statusBar');
const friendBanner = document.getElementById('friendBanner');
const messagesEl = document.getElementById('messages');
const typingIndicator = document.getElementById('typingIndicator');
const chatForm = document.getElementById('chatForm');
const msgInput = document.getElementById('msgInput');
const sendBtn = document.getElementById('sendBtn');
const nextBtn = document.getElementById('nextBtn');
const addFriendBtn = document.getElementById('addFriendBtn');
const stopBtn = document.getElementById('stopBtn');
const reportBtn = document.getElementById('reportBtn');

let isConnectedToPartner = false;
let currentUserNickname = null;
let typingTimeout = null;
let bannerTimeout = null;

function showFriendBanner(text) {
  friendBanner.textContent = text;
  friendBanner.classList.remove('hidden');
  clearTimeout(bannerTimeout);
  bannerTimeout = setTimeout(() => {
    friendBanner.classList.add('hidden');
  }, 4000);
}

// Theme toggle
themeToggle.addEventListener('click', () => {
  document.body.classList.toggle('light');
  themeToggle.textContent = document.body.classList.contains('light') ? '☀️' : '🌙';
});

// Friends panel toggle
friendsToggleBtn.addEventListener('click', () => {
  friendsPanel.classList.remove('hidden');
});

closeFriendsBtn.addEventListener('click', () => {
  friendsPanel.classList.add('hidden');
});

// Nickname + PIN Auth
function submitAuth(mode) {
  authMessage.textContent = '';
  socket.emit('auth-pin', {
    mode,
    nickname: nickInput.value,
    pin: pinInput.value
  });
}

registerBtn.addEventListener('click', () => submitAuth('register'));
loginBtn.addEventListener('click', () => submitAuth('login'));

logoutBtn.addEventListener('click', () => {
  socket.emit('logout-pin');
});

// Enable Start button when terms are checked
agreeTerms.addEventListener('change', () => {
  startBtn.disabled = !agreeTerms.checked;
});

function setChatEnabled(enabled) {
  isConnectedToPartner = enabled;
  msgInput.disabled = !enabled;
  sendBtn.disabled = !enabled;
  reportBtn.disabled = !enabled;
  addFriendBtn.disabled = !enabled;
  if (enabled) msgInput.focus();
}

function addMessage(text, type) {
  const div = document.createElement('div');
  div.className = `msg ${type}`;
  div.textContent = text;
  messagesEl.appendChild(div);
  messagesEl.scrollTop = messagesEl.scrollHeight;
}

function clearMessages() {
  messagesEl.innerHTML = '';
  typingIndicator.classList.add('hidden');
}

function startSearch() {
  clearMessages();
  setChatEnabled(false);
  statusBar.textContent = 'Searching for a stranger...';
  socket.emit('find-stranger');
}

startBtn.addEventListener('click', () => {
  welcomeScreen.classList.add('hidden');
  chatScreen.classList.remove('hidden');
  startSearch();
});

nextBtn.addEventListener('click', () => {
  startSearch();
});

addFriendBtn.addEventListener('click', () => {
  if (!isConnectedToPartner) return;
  if (!currentUserNickname) {
    friendsPanel.classList.remove('hidden');
    authMessage.textContent = 'Set a Nickname + PIN first to send friend requests.';
    return;
  }
  socket.emit('send-friend-request');
});

stopBtn.addEventListener('click', () => {
  setChatEnabled(false);
  socket.emit('stop-chat');
});

reportBtn.addEventListener('click', () => {
  if (!isConnectedToPartner) return;
  const confirmed = confirm('Report and block this stranger?');
  if (confirmed) {
    socket.emit('report-user', 'User reported from chat UI');
  }
});

chatForm.addEventListener('submit', (e) => {
  e.preventDefault();
  const text = msgInput.value.trim();
  if (!text || !isConnectedToPartner) return;
  socket.emit('send-message', text);
  socket.emit('typing', false);
  msgInput.value = '';
});

msgInput.addEventListener('input', () => {
  if (!isConnectedToPartner) return;
  socket.emit('typing', true);
  clearTimeout(typingTimeout);
  typingTimeout = setTimeout(() => {
    socket.emit('typing', false);
  }, 1000);
});

function renderFriendsData(data) {
  currentUserNickname = data.nickname;
  currentUserBadge.textContent = data.nickname;
  friendsToggleBtn.textContent = `Friends (${(data.friends || []).length})`;

  requestsList.innerHTML = '';
  if (!data.requests || data.requests.length === 0) {
    requestsList.innerHTML = '<li class="list-item"><span class="hint">No pending requests</span></li>';
  } else {
    data.requests.forEach((reqNick) => {
      const li = document.createElement('li');
      li.className = 'list-item';

      const span = document.createElement('span');
      span.textContent = reqNick;

      const btns = document.createElement('div');
      btns.style.display = 'flex';
      btns.style.gap = '6px';

      const acceptBtn = document.createElement('button');
      acceptBtn.className = 'btn primary small';
      acceptBtn.textContent = 'Accept';
      acceptBtn.addEventListener('click', () => {
        socket.emit('respond-friend-request', { requesterNickname: reqNick, accept: true });
      });

      const declineBtn = document.createElement('button');
      declineBtn.className = 'btn danger-outline small';
      declineBtn.textContent = 'Decline';
      declineBtn.addEventListener('click', () => {
        socket.emit('respond-friend-request', { requesterNickname: reqNick, accept: false });
      });

      btns.appendChild(acceptBtn);
      btns.appendChild(declineBtn);
      li.appendChild(span);
      li.appendChild(btns);
      requestsList.appendChild(li);
    });
  }

  friendsList.innerHTML = '';
  if (!data.friends || data.friends.length === 0) {
    friendsList.innerHTML = '<li class="list-item"><span class="hint">No friends yet. Add someone while chatting!</span></li>';
  } else {
    data.friends.forEach((f) => {
      const li = document.createElement('li');
      li.className = 'list-item';

      const left = document.createElement('span');
      const dot = document.createElement('span');
      dot.className = `status-dot ${f.online ? 'online' : 'offline'}`;
      left.appendChild(dot);
      left.appendChild(document.createTextNode(`${f.nickname} (${f.online ? 'Online' : 'Offline'})`));

      const chatBtn = document.createElement('button');
      chatBtn.className = 'btn primary small';
      chatBtn.textContent = 'Chat';
      chatBtn.disabled = !f.online;
      chatBtn.addEventListener('click', () => {
        friendsPanel.classList.add('hidden');
        welcomeScreen.classList.add('hidden');
        chatScreen.classList.remove('hidden');
        clearMessages();
        setChatEnabled(false);
        statusBar.textContent = `Connecting to ${f.nickname}...`;
        socket.emit('chat-with-friend', f.nickname);
      });

      li.appendChild(left);
      li.appendChild(chatBtn);
      friendsList.appendChild(li);
    });
  }
}

// Socket listeners
socket.on('online-count', (count) => {
  onlineCount.textContent = `${count} online`;
});

socket.on('auth-error', (data) => {
  authMessage.textContent = data.message;
});

socket.on('auth-success', (data) => {
  authMessage.textContent = '';
  pinInput.value = '';
  authBox.classList.add('hidden');
  loggedInBox.classList.remove('hidden');
  showFriendBanner(data.message);
});

socket.on('logged-out', () => {
  currentUserNickname = null;
  friendsToggleBtn.textContent = 'Friends';
  loggedInBox.classList.add('hidden');
  authBox.classList.remove('hidden');
  showFriendBanner('Logged out of Nickname + PIN profile.');
});

socket.on('profile-updated', (data) => {
  renderFriendsData(data);
});

socket.on('friend-notice', (data) => {
  showFriendBanner(data.message);
});

socket.on('waiting', (data) => {
  statusBar.textContent = data.message;
  addMessage(data.message, 'system');
  setChatEnabled(false);
});

socket.on('matched', (data) => {
  clearMessages();
  statusBar.textContent = data.partnerNickname
    ? `Connected with ${data.partnerNickname}`
    : 'Connected to a stranger';
  addMessage(data.message, 'system');
  setChatEnabled(true);
});

socket.on('message-sent', (payload) => {
  addMessage(payload.text, 'self');
});

socket.on('receive-message', (payload) => {
  typingIndicator.classList.add('hidden');
  addMessage(payload.text, 'stranger');
});

socket.on('partner-typing', (isTyping) => {
  typingIndicator.classList.toggle('hidden', !isTyping);
});

socket.on('partner-disconnected', (data) => {
  setChatEnabled(false);
  typingIndicator.classList.add('hidden');
  statusBar.textContent = 'Stranger disconnected';
  addMessage(data.message, 'system');
});

socket.on('chat-stopped', (data) => {
  setChatEnabled(false);
  typingIndicator.classList.add('hidden');
  statusBar.textContent = 'Disconnected';
  addMessage(data.message, 'system');
});

socket.on('reported', (data) => {
  setChatEnabled(false);
  typingIndicator.classList.add('hidden');
  statusBar.textContent = 'User reported';
  addMessage(data.message, 'system');
});
