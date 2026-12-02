(() => {
  const alphabet = "АБВГДЕЁЖЗИЙКЛМНОПРСТУФХЦЧШЩЪЫЬЭЮЯ".split("");
  const panel = document.getElementById("game-panel");
  const message = document.getElementById("bot-message");
  const newGameButton = document.getElementById("new-game-top");
  const cards = [document.getElementById("player-card-1"), document.getElementById("player-card-2")];
  const statuses = [document.getElementById("player-status-1"), document.getElementById("player-status-2")];
  const names = [...document.querySelectorAll(".player-name")];
  const conversation = document.querySelector(".conversation");
  const telegram = window.Telegram?.WebApp;
  let socket;
  let user;
  let game;
  let gameId = "";
  let inviteLink = "";
  let lobbies = [];
  let toastTimer;

  function escapeHtml(value) {
    return String(value).replace(/[&<>"']/g, (character) => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
    })[character]);
  }

  function setMessage(text) {
    message.innerHTML = `${escapeHtml(text)}<span class="message-time">только что</span>`;
  }

  function setPanel(html) {
    panel.innerHTML = html;
    panel.classList.remove("panel-in");
    void panel.offsetWidth;
    panel.classList.add("panel-in");
    conversation.scrollTop = conversation.scrollHeight;
  }

  function showToast(text) {
    document.querySelector(".toast")?.remove();
    clearTimeout(toastTimer);
    const toast = document.createElement("div");
    toast.className = "toast";
    toast.setAttribute("role", "status");
    toast.textContent = text;
    document.body.append(toast);
    toastTimer = setTimeout(() => toast.remove(), 2600);
  }

  function setPlayerNames(players = []) {
    names.forEach((element, index) => {
      element.textContent = players[index]?.name || `Игрок ${index + 1}`;
    });
  }

  function updatePlayers() {
    if (!game) {
      cards.forEach((card, index) => {
        card.classList.remove("active");
        statuses[index].textContent = "Готов к игре";
      });
      return;
    }

    setPlayerNames(game.players);
    cards.forEach((card, index) => {
      card.classList.toggle("active", game.phase === "playing" && index === game.currentPlayer);
      if (game.phase === "waiting") {
        statuses[index].textContent = game.players[index] ? "В игре" : "Ждём соперника";
      } else if (game.phase === "setup") {
        statuses[index].textContent = game.ready[index] ? "Слово загадано" : "Загадывает слово";
      } else if (game.phase === "playing") {
        statuses[index].textContent = index === game.currentPlayer ? "Ваш ход" : "Ждёт очереди";
      } else {
        statuses[index].textContent = game.winner === null ? "Игра окончена" : index === game.winner ? "Победитель!" : "Игра окончена";
      }
    });
  }

  function emit(event, payload = {}) {
    return new Promise((resolve, reject) => {
      if (!socket?.connected) {
        reject(new Error("Нет соединения с игрой. Проверьте интернет и попробуйте ещё раз."));
        return;
      }
      socket.timeout(8000).emit(event, payload, (timeoutError, response) => {
        if (timeoutError) {
          reject(new Error("Сервер долго не отвечает. Попробуйте ещё раз."));
        } else if (response?.error) {
          reject(new Error(response.error));
        } else {
          resolve(response || {});
        }
      });
    });
  }

  function showError(text) {
    showToast(text);
  }

  async function createGame() {
    try {
      const response = await emit("create_game");
      inviteLink = response.inviteLink;
      setGame(response.view);
      history.replaceState(null, "", `/?game=${encodeURIComponent(response.view.gameId)}`);
      setMessage("Игра создана! Отправьте приглашение другу, чтобы он присоединился со своего Telegram-профиля.");
    } catch (error) {
      showError(error.message);
    }
  }

  async function joinGame(id) {
    const normalizedId = id.trim().toUpperCase();
    if (!/^[A-F0-9]{6,12}$/.test(normalizedId)) {
      showError("Код игры должен содержать от 6 до 12 латинских букв или цифр.");
      return;
    }
    try {
      const response = await emit("join_game", { gameId: normalizedId });
      gameId = normalizedId;
      setGame(response.view);
      history.replaceState(null, "", `/?game=${encodeURIComponent(normalizedId)}`);
      setMessage("Вы присоединились! Каждый загадает слово для соперника.");
    } catch (error) {
      showError(error.message);
    }
  }

  async function refreshLobbies() {
    try {
      const response = await emit("list_lobbies");
      lobbies = response.lobbies || [];
      renderOpenLobbies();
    } catch (error) {
      showError(error.message);
    }
  }

  function renderOpenLobbies() {
    const list = document.getElementById("open-lobbies-list");
    if (!list) return;
    if (lobbies.length === 0) {
      list.innerHTML = '<p class="lobby-empty">Пока нет открытых лобби. Создайте первое!</p>';
      return;
    }
    list.innerHTML = lobbies.map((lobby) => `
      <div class="lobby-row">
        <div class="lobby-info">
          <strong>${escapeHtml(lobby.isMine ? "Ваше лобби" : lobby.hostName)}</strong>
          <span>Код: ${escapeHtml(lobby.gameId)}</span>
        </div>
        <button class="secondary-button lobby-join" type="button" data-lobby-id="${escapeHtml(lobby.gameId)}">${lobby.isMine ? "Открыть" : "Войти"}</button>
      </div>
    `).join("");
    list.querySelectorAll("[data-lobby-id]").forEach((button) => {
      button.addEventListener("click", () => joinGame(button.dataset.lobbyId));
    });
  }

  function setGame(nextGame) {
    game = nextGame;
    gameId = nextGame.gameId;
    updatePlayers();
    render();
  }

  function renderLobby(errorText = "") {
    game = null;
    gameId = "";
    inviteLink = "";
    updatePlayers();
    setMessage("Создайте игру и отправьте приглашение другу. Каждый подключается со своего профиля Telegram.");
    setPanel(`
      <div class="setup-panel">
        <div class="eyebrow">Игра для двоих · Telegram</div>
        <h1 class="game-title">Сыграем в слова?</h1>
        <p class="setup-copy">Создайте комнату и поделитесь приглашением. Друг откроет игру в своём Telegram — слова и ходы будут синхронизироваться между телефонами.</p>
        <button class="primary-button" id="create-game" type="button">Создать лобби <span aria-hidden="true">→</span></button>
        <div style="height:1px;background:#edf0f5;margin:20px 0;"></div>
        <form id="join-form" novalidate>
          <label class="eyebrow" for="room-code">Уже есть приглашение?</label>
          <div class="input-wrap" style="margin-top:9px">
            <input class="secret-input" id="room-code" maxlength="12" autocomplete="off" placeholder="Код игры" aria-label="Код игры">
          </div>
          <div class="setup-error" id="join-error" aria-live="polite">${escapeHtml(errorText)}</div>
          <div class="setup-actions">
            <span class="privacy-note">🔒 Слова видит только соперник</span>
            <button class="secondary-button" type="submit">Войти в игру</button>
          </div>
        </form>
        <section class="lobby-browser" aria-label="Открытые лобби">
          <div class="lobby-heading">
            <span class="eyebrow">Открытые лобби</span>
            <button class="lobby-refresh" id="refresh-lobbies" type="button">Обновить</button>
          </div>
          <div id="open-lobbies-list" aria-live="polite"></div>
        </section>
      </div>
    `);
    document.getElementById("create-game").addEventListener("click", createGame);
    document.getElementById("join-form").addEventListener("submit", (event) => {
      event.preventDefault();
      joinGame(document.getElementById("room-code").value);
    });
    document.getElementById("refresh-lobbies").addEventListener("click", refreshLobbies);
    renderOpenLobbies();
    if (socket?.connected) refreshLobbies();
  }

  function renderWaiting() {
    const isHost = game.playerIndex === 0;
    setMessage("Ждём второго игрока. Как только друг присоединится, каждый загадает слово.");
    setPanel(`
      <div class="handoff-panel">
        <div class="handoff-icon" aria-hidden="true">↗</div>
        <div class="eyebrow">Комната · ${escapeHtml(game.gameId)}</div>
        <h1 class="handoff-title">${isHost ? "Пригласите второго игрока" : "Вы в игре!"}</h1>
        <p class="handoff-text">${isHost ? "Отправьте ссылку другу или дождитесь, пока он войдёт в это лобби из списка открытых игр." : "Ждём, пока второй игрок подключится."}</p>
        ${isHost ? `
          <div class="input-wrap" style="margin-bottom:10px">
            <input class="secret-input" id="invite-link" readonly aria-label="Ссылка приглашения" value="${escapeHtml(inviteLink)}" style="font-size:11px">
          </div>
          <button class="primary-button" id="share-invite" type="button">Поделиться приглашением <span aria-hidden="true">↗</span></button>
          <p class="panel-hint">Или отправьте код игры: <strong>${escapeHtml(game.gameId)}</strong></p>
        ` : `<p class="panel-hint">Код игры: <strong>${escapeHtml(game.gameId)}</strong></p>`}
      </div>
    `);
    const shareButton = document.getElementById("share-invite");
    if (shareButton) {
      shareButton.addEventListener("click", async () => {
        const shareUrl = `https://t.me/share/url?url=${encodeURIComponent(inviteLink)}&text=${encodeURIComponent("Давай сыграем в «Слово за слово»!")}`;
        if (telegram?.openTelegramLink) {
          telegram.openTelegramLink(shareUrl);
          return;
        }
        try {
          await navigator.clipboard.writeText(inviteLink);
          showToast("Ссылка на приглашение скопирована");
        } catch {
          document.getElementById("invite-link").select();
          showToast("Скопируйте ссылку приглашения");
        }
      });
    }
  }

  function renderSetup() {
    const index = game.playerIndex;
    if (game.ready[index]) {
      setMessage("Слово загадано и надёжно спрятано. Ждём, пока соперник загадает своё.");
      setPanel(`
        <div class="handoff-panel">
          <div class="handoff-icon" aria-hidden="true">🔒</div>
          <h1 class="handoff-title">Слово спрятано!</h1>
          <p class="handoff-text">Ваше слово сохранено в комнате и не показывается сопернику. Игра начнётся, когда он тоже загадает слово.</p>
          <div class="panel-hint">Код игры: <strong>${escapeHtml(game.gameId)}</strong></div>
        </div>
      `);
      return;
    }

    setMessage("Загадайте слово для соперника. Никто не увидит его до конца игры.");
    setPanel(`
      <div class="setup-panel">
        <div class="eyebrow">Подготовка · игрок ${index + 1}</div>
        <h1 class="game-title">Загадайте слово</h1>
        <p class="setup-copy">Придумайте слово, которое будет отгадывать <strong>${escapeHtml(game.players[1 - index]?.name || "соперник")}</strong>. От 3 до 15 русских букв.</p>
        <form id="secret-form" novalidate>
          <div class="input-wrap">
            <input class="secret-input" id="secret-word" type="password" maxlength="15" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="Например, «ромашка»" aria-label="Загаданное слово">
            <button class="visibility-button" id="toggle-visibility" type="button" aria-label="Показать слово" title="Показать слово">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M2.5 12s3.3-6 9.5-6 9.5 6 9.5 6-3.3 6-9.5 6-9.5-6-9.5-6Z" stroke="currentColor" stroke-width="1.6"/><circle cx="12" cy="12" r="2.5" stroke="currentColor" stroke-width="1.6"/></svg>
            </button>
          </div>
          <div class="setup-error" id="setup-error" aria-live="polite"></div>
          <div class="setup-actions">
            <span class="privacy-note">🔒 Слово скрыто от соперника</span>
            <button class="primary-button" type="submit">Загадать <span aria-hidden="true">→</span></button>
          </div>
        </form>
      </div>
    `);

    const input = document.getElementById("secret-word");
    document.getElementById("toggle-visibility").addEventListener("click", (event) => {
      const hidden = input.type === "password";
      input.type = hidden ? "text" : "password";
      event.currentTarget.setAttribute("aria-label", hidden ? "Скрыть слово" : "Показать слово");
      input.focus();
    });
    document.getElementById("secret-form").addEventListener("submit", async (event) => {
      event.preventDefault();
      const word = input.value.trim().toLocaleUpperCase("ru-RU");
      const error = document.getElementById("setup-error");
      if (!/^[А-ЯЁ]{3,15}$/.test(word)) {
        error.textContent = "Введите одно русское слово длиной от 3 до 15 букв.";
        input.focus();
        return;
      }
      try {
        const response = await emit("submit_word", { gameId, word });
        setGame(response.view);
      } catch (submitError) {
        error.textContent = submitError.message;
      }
    });
  }

  function renderGame() {
    const isMyTurn = game.currentPlayer === game.playerIndex;
    const revealedLetters = game.revealedLetters || [];
    const letters = new Set(revealedLetters);
    const guesses = new Set(game.guesses);
    if (!isMyTurn) {
      setMessage(`Сейчас ход игрока ${game.players[game.currentPlayer]?.name || "соперника"}.`);
      setPanel(`
        <div class="handoff-panel">
          <div class="handoff-icon" aria-hidden="true">⏳</div>
          <div class="eyebrow">Раунд · игрок ${game.currentPlayer + 1}</div>
          <h1 class="handoff-title">Ход соперника</h1>
          <p class="handoff-text">Когда соперник выберет букву, ход автоматически перейдёт к вам.</p>
        </div>
      `);
      return;
    }

    const revealed = revealedLetters.length
      ? revealedLetters.map((letter) => `<span class="revealed-letter">${escapeHtml(letter)}</span>`).join("")
      : '<span class="revealed-empty">Пока нет открытых букв</span>';
    const keys = alphabet.map((letter) => {
      const guessed = guesses.has(letter);
      const correct = guessed && letters.has(letter);
      const incorrect = guessed && game.incorrectLetters?.includes(letter);
      return `<button class="key${correct ? " correct" : ""}${incorrect ? " incorrect" : ""}" type="button" data-letter="${letter}" ${guessed ? "disabled" : ""} aria-label="Буква ${letter}">${letter}</button>`;
    }).join("");
    setMessage(`Ваш ход! Отгадайте слово, которое загадал ${game.players[1 - game.playerIndex]?.name || "соперник"}.`);
    setPanel(`
      <div class="panel-top">
        <div><div class="eyebrow">Раунд · ${escapeHtml(game.players[game.playerIndex]?.name || "ваш ход")}</div><h1 class="game-title">Отгадайте слово</h1></div>
        <div class="turn-chip"><span class="online-dot"></span> ваш ход</div>
      </div>
      <div class="word-slots" aria-label="Угаданные буквы">${revealed}</div>
      <div class="game-meta"><span class="mistakes-label">Ошибки: <strong>${game.mistakes[game.playerIndex]}</strong></span><span class="mistakes-label">Попытки не ограничены</span></div>
      <div class="keyboard" aria-label="Клавиатура букв">${keys}</div>
      <p class="panel-hint">Нажмите букву или используйте клавиатуру</p>
    `);
    panel.querySelectorAll("[data-letter]").forEach((button) => {
      button.addEventListener("click", () => guess(button.dataset.letter));
    });
  }

  async function guess(letter) {
    try {
      await emit("guess_letter", { gameId, letter });
    } catch (error) {
      showError(error.message);
    }
  }

  function renderResult() {
    const solved = game.winReason === "solved";
    const winnerName = game.players[game.winner]?.name || `Игрок ${game.winner + 1}`;
    setMessage(`${winnerName} победил!`);
    setPanel(`
      <div class="handoff-panel">
        <div class="result-icon${solved ? "" : " lost"}" aria-hidden="true">${solved ? "🏆" : "✨"}</div>
        <div class="eyebrow">Игра окончена</div>
        <h1 class="handoff-title">${solved ? "Вот это слово!" : "Победа за игроком " + (game.winner + 1)}</h1>
        <p class="handoff-text">Отличная внимательность — побеждает ${escapeHtml(winnerName)}!</p>
        <p class="result-word">Загаданное слово: <strong>${escapeHtml(game.resultWord || "")}</strong></p>
        <div class="result-actions"><button class="secondary-button" id="replay-button" type="button">Новая игра <span aria-hidden="true">↻</span></button></div>
      </div>
    `);
    document.getElementById("replay-button").addEventListener("click", () => {
      game = null;
      gameId = "";
      history.replaceState(null, "", "/");
      renderLobby();
    });
  }

  function render() {
    updatePlayers();
    if (!game) return renderLobby();
    if (game.phase === "waiting") return renderWaiting();
    if (game.phase === "setup") return renderSetup();
    if (game.phase === "playing") return renderGame();
    if (game.phase === "result") return renderResult();
    renderLobby("Не удалось загрузить игру. Попробуйте создать новую.");
  }

  function handleGameUpdate(nextGame) {
    if (!nextGame || (gameId && nextGame.gameId !== gameId)) return;
    const previousPhase = game?.phase;
    const previousTurn = game?.currentPlayer;
    game = nextGame;
    gameId = nextGame.gameId;
    setPlayerNames(game.players);
    if (previousPhase === "waiting" && game.phase === "setup") {
      setMessage("Соперник присоединился! Теперь загадайте друг для друга слово.");
    } else if (previousTurn !== undefined && previousTurn !== game.currentPlayer && game.phase === "playing") {
      setMessage(`${game.players[game.currentPlayer]?.name || "Соперник"} теперь ходит.`);
    }
    render();
  }

  async function authenticate(devUser) {
    const body = devUser ? { devUser } : { initData: telegram?.initData || "" };
    const response = await fetch("/api/auth", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body)
    });
    const result = await readApiResponse(response);
    if (!response.ok) throw new Error(result.error || "Не удалось войти в игру.");
    user = result.user;
    if (result.botUsername) {
      document.querySelector(".header-status").innerHTML = `<span class="online-dot"></span> @${escapeHtml(result.botUsername)} · онлайн`;
    }
    if (typeof window.io !== "function") {
      throw new Error("Сервер игры не подключён. Нужен работающий Node.js сервер с Socket.IO, а не только статический сайт Vercel.");
    }
    socket = window.io({ auth: { token: result.token } });
    socket.on("connect", async () => {
      const requestedGame = new URLSearchParams(location.search).get("game")
        || telegram?.initDataUnsafe?.start_param?.replace(/^game_/, "");
      if (requestedGame) {
        try {
          const response = await emit("join_game", { gameId: requestedGame });
          inviteLink = `https://t.me/${result.botUsername || "your_bot"}?start=game_${requestedGame}`;
          setGame(response.view);
        } catch (error) {
          renderLobby(error.message);
        }
      } else {
        renderLobby();
      }
    });
    socket.on("game_update", handleGameUpdate);
    socket.on("lobby_list_update", (nextLobbies) => {
      lobbies = nextLobbies || [];
      renderOpenLobbies();
    });
    socket.on("connect_error", (error) => showError(error.message || "Не удалось подключиться к серверу игры."));
  }

  async function readApiResponse(response) {
    const contentType = response.headers.get("content-type") || "";
    if (!contentType.includes("application/json")) {
      throw new Error("Сервер игры не найден: Vercel опубликовал только статические файлы. Разверните проект как Node.js-сервис (например, на Render) и настройте домен бота на его HTTPS-адрес.");
    }
    try {
      return await response.json();
    } catch {
      throw new Error("Сервер игры вернул некорректный ответ. Проверьте конфигурацию Node.js-сервиса.");
    }
  }

  function showDevLogin() {
    setMessage("Локальный режим проверки. Выберите тестовый профиль; в Telegram вход выполняется автоматически.");
    setPanel(`
      <div class="setup-panel">
        <div class="eyebrow">Локальная разработка</div>
        <h1 class="game-title">Выберите тестовый профиль</h1>
        <p class="setup-copy">Эти профили доступны только при локальной настройке ALLOW_DEV_AUTH=true.</p>
        <div class="result-actions">
          <button class="primary-button" data-dev-player="1" type="button">Тестовый игрок 1</button>
          <button class="secondary-button" data-dev-player="2" type="button">Тестовый игрок 2</button>
        </div>
      </div>
    `);
    panel.querySelectorAll("[data-dev-player]").forEach((button) => {
      button.addEventListener("click", async () => {
        const number = button.dataset.devPlayer;
        try {
          await authenticate({ id: `dev-player-${number}`, name: `Тестовый игрок ${number}` });
        } catch (error) {
          showError(error.message);
        }
      });
    });
  }

  async function initialize() {
    if (telegram) {
      telegram.ready();
      telegram.expand();
    }
    try {
      const response = await fetch("/api/config");
      const config = await readApiResponse(response);
      if (telegram?.initData) {
        await authenticate();
      } else if (config.devAuth) {
        showDevLogin();
      } else {
        setPanel(`
          <div class="handoff-panel">
            <div class="handoff-icon" aria-hidden="true">✦</div>
            <h1 class="handoff-title">Откройте игру в Telegram</h1>
            <p class="handoff-text">Для подключения профиля и игры с другом запустите Mini App через чат Telegram-бота.</p>
          </div>
        `);
      }
    } catch (error) {
      setPanel(`
        <div class="handoff-panel">
          <div class="handoff-icon" aria-hidden="true">!</div>
          <h1 class="handoff-title">Не удалось подключиться</h1>
          <p class="handoff-text">${escapeHtml(error.message)}</p>
          <button class="secondary-button" id="retry-button" type="button">Попробовать ещё раз</button>
        </div>
      `);
      document.getElementById("retry-button").addEventListener("click", initialize);
    }
  }

  document.addEventListener("keydown", (event) => {
    if (event.ctrlKey || event.metaKey || event.altKey || event.target instanceof HTMLInputElement) return;
    const letter = event.key.toLocaleUpperCase("ru-RU");
    if (alphabet.includes(letter) && game?.phase === "playing" && game.currentPlayer === game.playerIndex) {
      event.preventDefault();
      guess(letter);
    }
  });

  newGameButton.addEventListener("click", () => {
    game = null;
    gameId = "";
    history.replaceState(null, "", "/");
    renderLobby();
  });

  setPlayerNames([{ name: "Игрок 1" }, { name: "Игрок 2" }]);
  initialize();
})();
