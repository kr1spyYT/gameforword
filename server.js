require("dotenv").config();

const crypto = require("node:crypto");
const path = require("node:path");
const express = require("express");
const { Bot, InlineKeyboard } = require("grammy");
const { createServer } = require("node:http");
const { Server } = require("socket.io");

const PORT = Number(process.env.PORT || 3000);
const BOT_TOKEN = process.env.BOT_TOKEN || "";
const APP_URL = (process.env.APP_URL || process.env.RENDER_EXTERNAL_URL || `http://localhost:${PORT}`).replace(/\/+$/, "");
const SESSION_SECRET = process.env.SESSION_SECRET || "";
const DEV_AUTH = process.env.ALLOW_DEV_AUTH === "true" && process.env.NODE_ENV !== "production";

if (!SESSION_SECRET) {
  throw new Error("SESSION_SECRET is required. Copy .env.example to .env and configure it.");
}
if (!BOT_TOKEN && !DEV_AUTH) {
  throw new Error("BOT_TOKEN is required. For local-only testing, set ALLOW_DEV_AUTH=true.");
}
if (process.env.NODE_ENV === "production" && DEV_AUTH) {
  throw new Error("Development authentication must never be enabled in production.");
}
if (process.env.NODE_ENV === "production" && !APP_URL.startsWith("https://")) {
  throw new Error("APP_URL must use HTTPS in production.");
}

const app = express();
const httpServer = createServer(app);
const io = new Server(httpServer);
const rooms = new Map();
let bot;
let botUsername = process.env.BOT_USERNAME || "";

app.disable("x-powered-by");
app.use(express.json({ limit: "16kb" }));

function safeEqual(left, right) {
  const leftBuffer = Buffer.from(left);
  const rightBuffer = Buffer.from(right);
  return leftBuffer.length === rightBuffer.length && crypto.timingSafeEqual(leftBuffer, rightBuffer);
}

function validateTelegramInitData(initData) {
  if (!BOT_TOKEN || typeof initData !== "string" || initData.length > 10_000) {
    throw new Error("Откройте игру через Telegram-бота.");
  }

  const params = new URLSearchParams(initData);
  const hash = params.get("hash");
  const authDate = Number(params.get("auth_date"));
  const userValue = params.get("user");
  if (!hash || !/^[a-f0-9]{64}$/i.test(hash) || !Number.isFinite(authDate) || !userValue) {
    throw new Error("Не удалось проверить профиль Telegram. Откройте игру заново из бота.");
  }
  if (Math.abs(Date.now() / 1000 - authDate) > 86_400) {
    throw new Error("Сеанс Telegram устарел. Откройте игру заново из бота.");
  }

  params.delete("hash");
  params.delete("signature");
  const dataCheckString = [...params.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([key, value]) => `${key}=${value}`)
    .join("\n");
  const secretKey = crypto.createHmac("sha256", "WebAppData").update(BOT_TOKEN).digest();
  const expectedHash = crypto.createHmac("sha256", secretKey).update(dataCheckString).digest("hex");
  if (!safeEqual(hash.toLowerCase(), expectedHash)) {
    throw new Error("Проверка Telegram не пройдена. Запустите приложение через бота.");
  }

  let telegramUser;
  try {
    telegramUser = JSON.parse(userValue);
  } catch {
    throw new Error("Telegram вернул некорректный профиль.");
  }
  if (!Number.isSafeInteger(telegramUser.id) || telegramUser.id < 1) {
    throw new Error("В профиле Telegram отсутствует корректный идентификатор.");
  }
  return {
    id: String(telegramUser.id),
    name: [telegramUser.first_name, telegramUser.last_name].filter(Boolean).join(" ").slice(0, 64) || "Игрок",
    username: typeof telegramUser.username === "string" ? telegramUser.username.slice(0, 32) : ""
  };
}

function signSession(user) {
  const payload = Buffer.from(JSON.stringify({ user, exp: Date.now() + 86_400_000 })).toString("base64url");
  const signature = crypto.createHmac("sha256", SESSION_SECRET).update(payload).digest("base64url");
  return `${payload}.${signature}`;
}

function verifySession(token) {
  if (typeof token !== "string" || token.length > 2048) return null;
  const [payload, signature, extra] = token.split(".");
  if (!payload || !signature || extra) return null;
  const expected = crypto.createHmac("sha256", SESSION_SECRET).update(payload).digest("base64url");
  if (!safeEqual(signature, expected)) return null;
  try {
    const data = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    if (typeof data.user?.id !== "string" || data.exp <= Date.now()) return null;
    return data.user;
  } catch {
    return null;
  }
}

app.get("/api/config", (_request, response) => {
  response.json({ devAuth: DEV_AUTH });
});

app.post("/api/auth", (request, response) => {
  try {
    let user;
    if (DEV_AUTH && request.body?.devUser) {
      const { id, name } = request.body.devUser;
      if (!["dev-player-1", "dev-player-2"].includes(id) || typeof name !== "string") {
        return response.status(400).json({ error: "Выберите тестового игрока." });
      }
      user = { id, name: name.slice(0, 64), username: "" };
    } else {
      user = validateTelegramInitData(request.body?.initData);
    }
    return response.json({ token: signSession(user), user, botUsername });
  } catch (error) {
    return response.status(401).json({ error: error.message });
  }
});

app.get("/health", (_request, response) => {
  response.json({ status: "ok", telegramBot: Boolean(bot) });
});

app.use(express.static(path.join(__dirname), { index: "index.html" }));

function requireSocketUser(socket, next) {
  const user = verifySession(socket.handshake.auth?.token);
  if (!user) return next(new Error("Войдите в игру через профиль Telegram."));
  socket.data.user = user;
  return next();
}

io.use(requireSocketUser);

function roomChannel(gameId) {
  return `game:${gameId}`;
}

function userChannel(userId) {
  return `user:${userId}`;
}

function playerIndex(room, userId) {
  return room.players.findIndex((player) => player?.id === userId);
}

function roomView(room, index) {
  const currentPlayer = room.currentPlayer;
  const visibleToCurrentPlayer = room.phase === "playing" && index === currentPlayer;
  const targetWord = room.targetWords[currentPlayer];
  return {
    gameId: room.id,
    phase: room.phase,
    players: room.players.map((entry) => entry ? { name: entry.name } : null),
    playerIndex: index,
    ready: room.ready.slice(),
    currentPlayer,
    revealedLetters: visibleToCurrentPlayer
      ? [...new Set(room.guesses[currentPlayer].filter((letter) => targetWord.includes(letter)))]
      : [],
    incorrectLetters: visibleToCurrentPlayer
      ? room.guesses[currentPlayer].filter((letter) => !targetWord.includes(letter))
      : [],
    guesses: room.guesses[currentPlayer].slice(),
    mistakes: room.mistakes.slice(),
    winner: room.winner,
    winReason: room.winReason,
    resultWord: room.phase === "result" ? room.targetWords[room.winReason === "solved" ? room.winner : 1 - room.winner] : null
  };
}

function broadcastRoom(room) {
  room.players.forEach((player, index) => {
    if (player) io.to(`${roomChannel(room.id)}:${player.id}`).emit("game_update", roomView(room, index));
  });
}

function getOpenLobbies(userId) {
  return [...rooms.values()]
    .filter((room) => room.phase === "waiting" && !room.players[1])
    .sort((left, right) => right.createdAt - left.createdAt)
    .slice(0, 20)
    .map((room) => ({
      gameId: room.id,
      hostName: room.players[0]?.name || "Игрок",
      isMine: room.players[0]?.id === userId
    }));
}

function broadcastLobbyLists() {
  for (const socket of io.sockets.sockets.values()) {
    socket.emit("lobby_list_update", getOpenLobbies(socket.data.user.id));
  }
}

function ackError(ack, message) {
  if (typeof ack === "function") ack({ error: message });
}

function makeRoomId() {
  let id;
  do {
    id = crypto.randomBytes(5).toString("hex").toUpperCase();
  } while (rooms.has(id));
  return id;
}

function attachPlayer(socket, room, index) {
  const user = socket.data.user;
  socket.join(`${roomChannel(room.id)}:${user.id}`);
  room.players[index] = { id: user.id, name: user.name };
  room.lastActivity = Date.now();
}

io.on("connection", (socket) => {
  const user = socket.data.user;
  socket.join(userChannel(user.id));

  socket.on("list_lobbies", (_payload, ack) => {
    if (typeof ack === "function") ack({ lobbies: getOpenLobbies(user.id) });
  });

  socket.on("create_game", (_payload, ack) => {
    const id = makeRoomId();
    const room = {
      id,
      phase: "waiting",
      players: [null, null],
      targetWords: [null, null],
      ready: [false, false],
      currentPlayer: 0,
      guesses: [[], []],
      mistakes: [0, 0],
      winner: null,
      winReason: null,
      createdAt: Date.now(),
      lastActivity: Date.now()
    };
    rooms.set(id, room);
    attachPlayer(socket, room, 0);
    if (typeof ack === "function") {
      ack({
        view: roomView(room, 0),
        inviteLink: botUsername ? `https://t.me/${botUsername}?start=game_${id}` : `${APP_URL}/?game=${id}`
      });
    }
    broadcastRoom(room);
    broadcastLobbyLists();
  });

  socket.on("join_game", (payload, ack) => {
    const id = typeof payload?.gameId === "string" ? payload.gameId.trim().toUpperCase() : "";
    const room = rooms.get(id);
    if (!room) return ackError(ack, "Эта игра не найдена. Возможно, ссылка устарела.");
    const existingIndex = playerIndex(room, user.id);
    if (existingIndex >= 0) {
      attachPlayer(socket, room, existingIndex);
      if (typeof ack === "function") ack({ view: roomView(room, existingIndex) });
      broadcastRoom(room);
      return;
    }
    if (room.phase !== "waiting" || room.players[1]) {
      return ackError(ack, "В этой игре уже участвуют два игрока.");
    }
    if (room.players[0]?.id === user.id) {
      return ackError(ack, "Отправьте ссылку сопернику — для второй роли нужен другой профиль Telegram.");
    }
    attachPlayer(socket, room, 1);
    room.phase = "setup";
    room.lastActivity = Date.now();
    if (typeof ack === "function") ack({ view: roomView(room, 1) });
    broadcastRoom(room);
    broadcastLobbyLists();
  });

  socket.on("resume_game", (payload, ack) => {
    const id = typeof payload?.gameId === "string" ? payload.gameId.trim().toUpperCase() : "";
    const room = rooms.get(id);
    if (!room) return ackError(ack, "Эта игра больше недоступна.");
    const index = playerIndex(room, user.id);
    if (index < 0) return ackError(ack, "Ваш профиль не участвует в этой игре.");
    attachPlayer(socket, room, index);
    if (typeof ack === "function") ack({ view: roomView(room, index) });
    broadcastRoom(room);
  });

  socket.on("submit_word", (payload, ack) => {
    const room = typeof payload?.gameId === "string" ? rooms.get(payload.gameId) : null;
    if (!room) return ackError(ack, "Игра не найдена.");
    const index = playerIndex(room, user.id);
    if (index < 0) return ackError(ack, "Вы не участвуете в этой игре.");
    if (room.phase !== "setup" || room.ready[index]) return ackError(ack, "Сейчас нельзя загадать слово.");
    const word = typeof payload?.word === "string" ? payload.word.trim().toLocaleUpperCase("ru-RU") : "";
    if (!/^[А-ЯЁ]{3,15}$/.test(word)) return ackError(ack, "Введите одно русское слово от 3 до 15 букв.");
    room.targetWords[1 - index] = word;
    room.ready[index] = true;
    room.phase = room.ready.every(Boolean) ? "playing" : "setup";
    room.lastActivity = Date.now();
    if (typeof ack === "function") ack({ view: roomView(room, index) });
    broadcastRoom(room);
  });

  socket.on("guess_letter", (payload, ack) => {
    const room = typeof payload?.gameId === "string" ? rooms.get(payload.gameId) : null;
    if (!room) return ackError(ack, "Игра не найдена.");
    const index = playerIndex(room, user.id);
    if (index < 0) return ackError(ack, "Вы не участвуете в этой игре.");
    if (room.phase !== "playing" || index !== room.currentPlayer) {
      return ackError(ack, "Сейчас ход другого игрока.");
    }
    const letter = typeof payload?.letter === "string" ? payload.letter.toLocaleUpperCase("ru-RU") : "";
    if (!/^[А-ЯЁ]$/.test(letter)) return ackError(ack, "Выберите одну русскую букву.");
    if (room.guesses[index].includes(letter)) return ackError(ack, "Эта буква уже проверена.");

    room.guesses[index].push(letter);
    const word = room.targetWords[index];
    if (word.includes(letter) && [...word].every((character) => room.guesses[index].includes(character))) {
      room.phase = "result";
      room.winner = index;
      room.winReason = "solved";
    } else {
      if (!word.includes(letter)) room.mistakes[index] += 1;
      room.currentPlayer = 1 - index;
    }
    room.lastActivity = Date.now();
    if (typeof ack === "function") ack({ view: roomView(room, index) });
    broadcastRoom(room);
  });
});

const expiry = setInterval(() => {
  const staleBefore = Date.now() - 24 * 60 * 60 * 1000;
  let removedRoom = false;
  for (const [id, room] of rooms) {
    if (room.lastActivity < staleBefore) {
      rooms.delete(id);
      removedRoom = true;
    }
  }
  if (removedRoom) broadcastLobbyLists();
}, 60 * 60 * 1000);
expiry.unref();

async function start() {
  await new Promise((resolve) => httpServer.listen(PORT, resolve));
  console.log(`Game server listening on port ${PORT}`);

  if (!BOT_TOKEN) {
    console.warn("Telegram bot is disabled. Local development authentication is enabled.");
    return;
  }

  bot = new Bot(BOT_TOKEN);
  try {
    const me = await bot.api.getMe();
    botUsername = me.username || botUsername;
    await bot.api.setMyCommands([
      { command: "start", description: "Открыть игру" },
      { command: "help", description: "Как играть" }
    ]);
    await bot.api.setChatMenuButton({
      menu_button: { type: "web_app", text: "Играть", web_app: { url: APP_URL } }
    });

    bot.command("start", async (context) => {
      const payload = context.match.trim();
      const gameId = payload.startsWith("game_") ? payload.slice(5).toUpperCase() : "";
      const url = new URL(APP_URL);
      if (gameId) url.searchParams.set("game", gameId);
      const keyboard = new InlineKeyboard().webApp(gameId ? "Присоединиться к игре" : "Играть", url.toString());
      await context.reply(
        gameId
          ? "Вас пригласили сыграть в «Слово за слово»! Откройте игру кнопкой ниже."
          : "Привет! Загадайте слово для соперника и по очереди угадывайте буквы. Создайте игру и отправьте другу ссылку.",
        { reply_markup: keyboard }
      );
    });
    bot.command("help", async (context) => {
      await context.reply("Создайте игру, отправьте другу ссылку и загадайте друг для друга слово от 3 до 15 русских букв. Ходы чередуются.");
    });

    bot.catch((error) => console.error("Telegram bot error:", error));
    bot.start({ onStart: () => console.log(`Telegram bot @${botUsername} is running`) });
  } catch (error) {
    console.error("Could not start Telegram bot. Check BOT_TOKEN, APP_URL and BotFather setup.", error);
    process.exitCode = 1;
  }
}

start().catch((error) => {
  console.error("Server startup failed:", error);
  process.exitCode = 1;
});
