// Бэкенд VK Mini App «Видеорегистратор»
// Запуск: npm install, затем npm start
// Этот же код можно использовать как VK Cloud Function — см. комментарий в конце файла.

require('dotenv').config();
const express = require('express');
const cors = require('cors');
const axios = require('axios');
const FormData = require('form-data');
const { ADAPTERS, getAdapter, detectAdapter } = require('./adapters');

const app = express();
app.use(cors());
app.use(express.json({ limit: '50mb' }));
app.use(express.raw({ type: ['video/*', 'application/octet-stream'], limit: '500mb' })); // для приёма видео от фронтенда

const VK_TOKEN = process.env.VK_ACCESS_TOKEN;
const GROUP_ID = process.env.VK_GROUP_ID;

// ---------- Вспомогательные функции ----------

// Универсальный вызов VK API.
// token — токен пользователя из мини-приложения (передаётся фронтендом),
// либо серверный VK_TOKEN как запасной вариант.
async function vkApi(method, params = {}, token = VK_TOKEN) {
  const { data } = await axios.get(`https://api.vk.com/method/${method}`, {
    params: { ...params, v: '5.199' },
    headers: { Authorization: `Bearer ${token}` },
  });
  if (data.error) {
    throw new Error(`VK API ${method}: ${data.error.error_msg}`);
  }
  return data.response;
}

// Проверка, что пользователь — администратор группы (нужно для постинга)
async function checkAdmin(userId) {
  const members = await vkApi('groups.isMember', { group_id: GROUP_ID, user_id: userId });
  if (!members) throw new Error('Вы не состоите в группе');
  const admins = await vkApi('groups.getMembers', {
    group_id: GROUP_ID,
    filter: 'managers',
  });
  return admins.items.includes(Number(userId));
}

// ---------- Маршруты ----------

// Проверка, что сервер жив
app.get('/api/ping', (req, res) => {
  res.json({ ok: true, message: 'Сервер работает!' });
});

// Список поддерживаемых моделей регистраторов (для выпадающего списка в приложении)
app.get('/api/dashcam/models', (req, res) => {
  res.json({
    models: ADAPTERS.map((a) => ({ id: a.id, brand: a.brand, model: a.model })),
  });
});

// 1. Проверка связи с регистратором.
// Если передан model — используем его адаптер, иначе пробуем автоопределение.
app.post('/api/dashcam/connect', async (req, res) => {
  const { ip, model } = req.body; // ip: "192.168.0.1", model: id адаптера (необязательно)
  if (!ip) return res.status(400).json({ error: 'Не указан IP регистратора' });
  try {
    let adapter = model ? getAdapter(model) : null;
    if (model && !adapter) return res.status(400).json({ error: 'Неизвестная модель' });
    if (!adapter) adapter = await detectAdapter(ip);
    if (!adapter) {
      return res.status(404).json({
        error: 'Регистратор не опознан',
        hint: 'Эта модель пока не поддерживается. Используйте быструю отправку видео с телефона.',
        models: ADAPTERS.map((a) => ({ id: a.id, brand: a.brand, model: a.model })),
      });
    }
    const files = await adapter.listFiles(ip);
    res.json({ ok: true, adapter: adapter.id, files });
  } catch (e) {
    res.status(502).json({
      error: 'Не удалось подключиться к регистратору',
      hint: 'Убедитесь, что телефон/ПК подключён к Wi-Fi регистратора, и IP верный',
    });
  }
});

// 2. Скачивание файла с регистратора и отправка его в VK
app.post('/api/dashcam/upload', async (req, res) => {
  const { ip, fileName, userId, caption, model, vkToken } = req.body;
  if (!ip || !fileName || !userId) {
    return res.status(400).json({ error: 'Нужны ip, fileName и userId' });
  }

  try {
    // Определяем адаптер (по модели или автоопределение)
    let adapter = model ? getAdapter(model) : null;
    if (!adapter) adapter = await detectAdapter(ip);
    if (!adapter) return res.status(404).json({ error: 'Регистратор не опознан' });

    // Скачиваем видео с регистратора через адаптер
    const video = await axios.get(adapter.fileUrl(ip, fileName), {
      responseType: 'stream',
      timeout: 120000,
    });

    // Получаем адрес для загрузки видео в VK
    const userToken = vkToken || VK_TOKEN;
    const uploadServer = await vkApi('video.save', { name: fileName, group_id: GROUP_ID }, userToken);

    // Загружаем файл на сервер VK
    const form = new FormData();
    form.append('video_file', video.data, fileName);
    const { data: saved } = await axios.post(uploadServer.upload_url, form, {
      headers: form.getHeaders(),
      maxBodyLength: Infinity,
    });

    // Сохраняем видео и привязываем к группе
    const videoResp = await vkApi('video.save', {
      name: fileName,
      group_id: GROUP_ID,
      video_file: saved.video_file ?? saved.save_result,
    }, userToken);

    // Пост на стену делает фронтенд (токен привязан к IP устройства)
    res.json({ ok: true, attachment: `video${videoResp.owner_id}_${videoResp.video_id}` });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: e.message });
  }
});

// 3. Ручная загрузка видео (файл уже скачан на телефон/браузер)
// Фронтенд присылает бинарные данные видео + метаданные в заголовках.
app.post('/api/vk/upload-video', async (req, res) => {
  try {
    const fileName = decodeURIComponent(req.headers['x-file-name'] || 'dashcam.mp4');
    const caption = decodeURIComponent(req.headers['x-caption'] || '');
    const userToken = req.headers['x-vk-token'] || VK_TOKEN;
    // Ключ сообщества — для постинга в группу от её имени (если мини-приложение его передало)
    const communityToken = req.headers['x-community-token'] || null;
    const videoBuffer = req.body;

    if (!videoBuffer || !videoBuffer.length) {
      return res.status(400).json({ error: 'Пустое видео' });
    }

    // 1. Получаем сервер загрузки
    const save1 = await vkApi('video.save', { name: fileName, group_id: GROUP_ID }, userToken);
    const uploadUrl = save1.upload_url;

    // 2. Загружаем видео
    const form = new FormData();
    form.append('video_file', videoBuffer, { filename: fileName, contentType: 'video/mp4' });
    const { data: up } = await axios.post(uploadUrl, form, {
      headers: form.getHeaders(),
      maxBodyLength: Infinity,
    });

    // 3. Сохраняем видео (получаем video_id и owner_id)
    const saved = await vkApi('video.save', {
      name: fileName,
      group_id: GROUP_ID,
      video_file: up.video_file ?? up.save_result,
    }, userToken);
    const attachment = `video${saved.owner_id}_${saved.video_id}`;

    // Пост на стену делает фронтенд: токен пользователя привязан к IP телефона,
    // поэтому wall.post с сервера был бы отклонён ВК.
    res.json({ ok: true, attachment });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: e.message });
  }
});

// Пост на стену группы серверным ключом сообщества.
// Ключ сообщества не привязан к IP — в отличие от пользовательских токенов.
app.post('/api/vk/post-to-wall', async (req, res) => {
  const { attachment, caption } = req.body;
  if (!attachment) return res.status(400).json({ error: 'Нет attachment' });
  try {
    const post = await vkApi('wall.post', {
      owner_id: `-${GROUP_ID}`,
      from_group: 1,
      message: caption || '',
      attachments: attachment,
    });
    res.json({ ok: true, postId: post.post_id });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`Сервер запущен: http://localhost:${PORT}`);
});

// ---------- VK Cloud Function ----------
// Если вы будете деплоить это в VK Cloud (cloud.vk.com), оберните app в функцию:
//
//   const serverless = require('serverless-http');
//   exports.handler = serverless(app);
//
// и добавьте зависимость "serverless-http" в package.json.
