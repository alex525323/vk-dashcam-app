// Адаптеры регистраторов.
// Каждый адаптер — это "переводчик" для конкретной марки/модели:
// он знает, по каким адресам регистратор отдаёт список файлов и сами файлы.
//
// Чтобы добавить новую модель — создайте объект по образцу ниже
// и добавьте его в массив ADAPTERS. Остальной код менять не нужно.

const axios = require('axios');

// Базовый шаблон адаптера:
// {
//   id: 'unique-id',          // короткое имя, например 'mio-g1'
//   brand: 'Mio',             // марка
//   model: 'MiVue G1',        // модель
//   probePath: '/cgi-bin/...',// адрес, по которому проверяем, что это ТОТ регистратор
//   listFiles(ip) { ... },    // вернуть Promise со списком файлов
//   fileUrl(ip, name) { ... } // вернуть ссылку для скачивания файла
// }

const genericCgiAdapter = {
  id: 'generic-cgi',
  brand: 'Универсальный (CGI)',
  model: 'Регистраторы с CGI-интерфейсом (Mio, SilverStone и др.)',
  probePath: '/cgi-bin/record_file.cgi?action=list',

  async listFiles(ip) {
    const { data } = await axios.get(`http://${ip}${this.probePath}`, { timeout: 5000 });
    // Здесь нужно разбирать ответ конкретного регистратора.
    // Пример: если регистратор возвращает JSON — вернуть массив объектов {name, size}.
    return Array.isArray(data) ? data : [];
  },

  fileUrl(ip, name) {
    return `http://${ip}/cgi-bin/record_file.cgi?action=download&name=${encodeURIComponent(name)}`;
  },
};

// Сюда добавляем новые адаптеры по мере поддержки моделей
const ADAPTERS = [
  genericCgiAdapter,
  // { id: 'thinkware', brand: 'Thinkware', ... },
];

// Найти адаптер по id
function getAdapter(id) {
  return ADAPTERS.find((a) => a.id === id) || null;
}

// Автоопределение: опрашиваем все адаптеры и возвращаем тот,
// который ответил на probePath. Так пользователю не нужно знать модель.
async function detectAdapter(ip) {
  for (const adapter of ADAPTERS) {
    try {
      await axios.get(`http://${ip}${adapter.probePath}`, { timeout: 3000 });
      return adapter;
    } catch (e) {
      // этот адаптер не подошёл — пробуем следующий
    }
  }
  return null;
}

module.exports = { ADAPTERS, getAdapter, detectAdapter };
