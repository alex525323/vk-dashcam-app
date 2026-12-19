// Логика мини-приложения: подключение к регистратору и отправка видео в VK.
// Все комментарии на русском — можно править даже без опыта.

// Адрес бэкенда на Render. Для локального теста можно вернуть http://localhost:3000
const BACKEND_URL = 'https://vk-dashcam-backend.onrender.com';

// ID мини-приложения ВКонтакте (vk.com/editapp)
const APP_ID = 54976670;

// ID группы ВКонтакте, в которую публикуем видео
const GROUP_ID = 244315810;

// Запускаем мост VK — через него приложение получает данные пользователя
let bridge = null;
if (window.vkBridge) {
  bridge = window.vkBridge;
} else {
  // Если мини-приложение открыто не внутри ВК, vkBridge может не существовать —
  // тогда работаем в режиме "локального теста" в обычном браузере.
  console.warn('vkBridge не найден. Запуск в тестовом режиме.');
}

let selectedFile = null;   // выбранный файл на регистраторе
let userVkId = null;       // ID пользователя ВК

// ---------- Утилиты ----------

function setStatus(el, text, type = '') {
  el.textContent = text;
  el.className = 'status' + (type ? ' ' + type : '');
}

async function api(path, options = {}) {
  const res = await fetch(`${BACKEND_URL}${path}`, {
    headers: { 'Content-Type': 'application/json' },
    ...options,
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || 'Ошибка сервера');
  return data;
}

// ---------- Инициализация ----------

document.getElementById('backendUrl').textContent = BACKEND_URL;

async function loadModels() {
  try {
    const data = await api('/api/dashcam/models');
    const select = document.getElementById('dashcamModel');
    data.models.forEach((m) => {
      const opt = document.createElement('option');
      opt.value = m.id;
      opt.textContent = `${m.brand} — ${m.model}`;
      select.appendChild(opt);
    });
  } catch (e) {
    console.warn('Не удалось загрузить список моделей:', e);
  }
}

async function init() {
  loadModels();
  if (!bridge) return;

  // Обязательно: инициализация моста VK — без этого приложение не считается запущенным
  try {
    await bridge.send('VKWebAppInit');
  } catch (e) {
    console.warn('VKWebAppInit:', e);
  }

  try {
    // Получаем токен пользователя — он нужен бэкенду для постинга в группу
    const tokenData = await bridge.send('VKWebAppGetAuthToken', {
      app_id: APP_ID,
      scope: 'video,wall,groups',
    });
    // Сохраняем токен для дальнейшей передачи на бэкенд
    window.__vkToken = tokenData.access_token;

    // Получаем ключ доступа сообщества — он позволяет постить в группу
    // от имени группы без серверного токена
    try {
      const community = await bridge.send('VKWebAppGetCommunityToken', {
        group_id: GROUP_ID,
      });
      window.__communityToken = community.access_token;
    } catch (e) {
      console.warn('Не удалось получить ключ сообщества:', e);
    }
  } catch (e) {
    console.warn('Не удалось получить токен ВК:', e);
  }

  try {
    const user = await bridge.send('VKWebAppGetUserInfo');
    userVkId = user.id;
  } catch (e) {
    console.warn('Не удалось получить данные пользователя:', e);
  }
}

// ---------- Шаг 1: Подключение ----------

document.getElementById('connectBtn').addEventListener('click', async () => {
  const ip = document.getElementById('dashcamIp').value.trim();
  const model = document.getElementById('dashcamModel').value;
  const status = document.getElementById('connectStatus');
  const btn = document.getElementById('connectBtn');

  if (!ip) { setStatus(status, 'Введите IP регистратора', 'error'); return; }

  btn.disabled = true;
  setStatus(status, 'Подключаюсь…', 'loading');
  try {
    const data = await api('/api/dashcam/connect', {
      method: 'POST',
      body: JSON.stringify({ ip, model }),
    });
    setStatus(status, 'Подключено! Найдено записей: ' + (data.files?.length ?? '?'), 'ok');
    renderFiles(data.files || []);
    document.getElementById('filesCard').classList.remove('hidden');
    document.getElementById('uploadCard').classList.remove('hidden');
  } catch (e) {
    setStatus(status, e.message, 'error');
  } finally {
    btn.disabled = false;
  }
});

// ---------- Шаг 2: Список файлов ----------

function renderFiles(files) {
  const list = document.getElementById('fileList');
  list.innerHTML = '';
  files.forEach((f) => {
    const li = document.createElement('li');
    li.textContent = f.name || f;
    li.onclick = () => {
      document.querySelectorAll('.file-list li').forEach(x => x.classList.remove('selected'));
      li.classList.add('selected');
      selectedFile = f.name || f;
    };
    list.appendChild(li);
  });
}

// ---------- Шаг 3: Отправка в VK ----------

document.getElementById('uploadBtn').addEventListener('click', async () => {
  const ip = document.getElementById('dashcamIp').value.trim();
  const model = document.getElementById('dashcamModel').value;
  const caption = document.getElementById('caption').value.trim();
  const status = document.getElementById('uploadStatus');
  const btn = document.getElementById('uploadBtn');

  if (!selectedFile) { setStatus(status, 'Сначала выберите файл', 'error'); return; }
  if (!userVkId && !window.__vkToken) {
    setStatus(status, 'Откройте приложение внутри ВКонтакте — нужен ваш профиль', 'error');
    return;
  }

  btn.disabled = true;
  setStatus(status, 'Загружаю видео в ВК… Это может занять пару минут', 'loading');
  try {
    const data = await api('/api/dashcam/upload', {
      method: 'POST',
      body: JSON.stringify({
        ip,
        fileName: selectedFile,
        userId: userVkId,
        caption,
        model,
        vkToken: window.__vkToken, // токен пользователя — бэкенд будет использовать его
      }),
    });
    // Публикуем пост на стене группы с устройства пользователя
    await postToWall(data.attachment, caption || 'Видео с регистратора');
    setStatus(status, 'Готово! Видео опубликовано в группе 🎉', 'ok');
  } catch (e) {
    setStatus(status, 'Ошибка: ' + e.message, 'error');
  } finally {
    btn.disabled = false;
  }
});

// ---------- Вызов VK API с клиента через JSONP ----------
// Токен пользователя привязан к IP устройства, поэтому wall.post
// выполняем прямо с телефона. JSONP работает через <script> — CORS не мешает.
function vkApiClient(method, params, token) {
  return new Promise((resolve, reject) => {
    const cbName = 'vk_cb_' + Date.now();
    const script = document.createElement('script');
    window[cbName] = (data) => {
      delete window[cbName];
      script.remove();
      if (data.error) reject(new Error(`VK API ${method}: ${data.error.error_msg}`));
      else resolve(data.response);
    };
    const qs = new URLSearchParams({
      ...params,
      access_token: token,
      v: '5.199',
      callback: cbName,
    });
    script.src = `https://api.vk.com/method/${method}?${qs}`;
    script.onerror = () => reject(new Error('VK API: ошибка сети'));
    document.head.appendChild(script);
  });
}

// Публикация поста на стене группы.
// Пробуем ключ сообщества, затем токен пользователя — у них разные права.
async function postToWall(attachment, caption) {
  const tokens = [window.__communityToken, window.__vkToken].filter(Boolean);
  if (!tokens.length) throw new Error('Нет токена ВК — откройте приложение внутри ВКонтакте');
  let lastError = null;
  for (const token of tokens) {
    try {
      await vkApiClient('wall.post', {
        owner_id: `-${GROUP_ID}`,
        from_group: 1,
        message: caption,
        attachments: attachment,
      }, token);
      return;
    } catch (e) {
      lastError = e;
    }
  }
  // Последний вариант: серверный ключ сообщества (не привязан к IP)
  try {
    await api('/api/vk/post-to-wall', {
      method: 'POST',
      body: JSON.stringify({ attachment, caption }),
    });
  } catch (e) {
    throw lastError || e;
  }
}

// ---------- Универсальная отправка: файл с телефона ----------

document.getElementById('localUploadBtn').addEventListener('click', async () => {
  const fileInput = document.getElementById('videoFile');
  const caption = document.getElementById('localCaption').value.trim();
  const status = document.getElementById('localUploadStatus');
  const btn = document.getElementById('localUploadBtn');
  const file = fileInput.files[0];

  if (!file) { setStatus(status, 'Выберите видеофайл', 'error'); return; }
  if (!file.type.startsWith('video/')) {
    setStatus(status, 'Это не видеофайл. Выберите видео.', 'error');
    return;
  }

  btn.disabled = true;
  setStatus(status, 'Загружаю в ВК… Это может занять пару минут', 'loading');
  try {
    const res = await fetch(`${BACKEND_URL}/api/vk/upload-video`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/octet-stream',
        'X-File-Name': encodeURIComponent(file.name),
        'X-Caption': encodeURIComponent(caption),
        'X-Vk-Token': window.__vkToken || '',
        'X-Community-Token': window.__communityToken || '',
      },
      body: file,
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Ошибка сервера');

    // Публикуем пост на стене группы с устройства пользователя
    // (токен привязан к его IP — с сервера ВК бы отклонил запрос)
    await postToWall(data.attachment, caption);

    setStatus(status, 'Готово! Видео опубликовано в группе 🎉', 'ok');
  } catch (e) {
    setStatus(status, 'Ошибка: ' + e.message, 'error');
  } finally {
    btn.disabled = false;
  }
});

init();
