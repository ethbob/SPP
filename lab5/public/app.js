const $ = id => document.getElementById(id);
const fmt = new Intl.NumberFormat('ru-RU');
const pageSize = 25;
let page = 1;
let requestId = 0;

// Единственная функция для обмена данными с сервером.
async function gql(query, variables = {}) {
  const response = await fetch('/graphql', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ query, variables })
  });
  const result = await response.json();
  if (!response.ok || result.errors) {
    throw new Error(result.errors?.map(e => e.message).join('; ') || 'Ошибка сервера');
  }
  return result.data;
}

function sourceCards(sources) {
  $('sources').replaceChildren();
  $('total').textContent = fmt.format(sources.reduce((sum, item) => sum + item.count, 0));
  for (const { source, count } of sources) {
    const card = document.createElement('div');
    card.className = 'source-card';
    const info = document.createElement('div');
    const link = document.createElement('a');
    link.href = source.website;
    link.textContent = source.code;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    const name = document.createElement('small');
    name.textContent = source.name;
    const value = document.createElement('strong');
    value.textContent = fmt.format(count);
    info.append(link, name);
    card.append(info, value);
    $('sources').append(card);
  }
}

function renderTable(items, options) {
  const columns = [
    { title: 'Время UTC', read: e => e.time.replace('T', ' ').slice(0, 19), class: 'time' },
    { title: 'Место', read: e => e.location.name },
    { title: 'Магнитуда', read: e => e.magnitude.toFixed(2), class: 'numeric magnitude' },
    ...(options.type ? [{ title: 'Тип', read: e => e.magnitudeType ?? '—' }] : []),
    ...(options.depth ? [{ title: 'Глубина, км', read: e => e.depth.toFixed(1), class: 'numeric' }] : []),
    ...(options.coordinates ? [{ title: 'Широта, долгота', read: e => {
      const c = e.location.coordinates;
      return `${c.latitude.toFixed(3)}, ${c.longitude.toFixed(3)}`;
    }, class: 'numeric' }] : []),
    { title: 'Источник', read: e => e.source.code, class: 'source' }
  ];
  const head = document.createElement('tr');
  for (const col of columns) {
    const th = document.createElement('th');
    th.textContent = col.title;
    head.append(th);
  }
  $('table-head').replaceChildren(head);
  $('table-body').replaceChildren();
  if (!items.length) {
    const row = document.createElement('tr');
    const td = document.createElement('td');
    td.colSpan = columns.length;
    td.textContent = 'Ничего не найдено';
    row.append(td);
    $('table-body').append(row);
    return;
  }
  for (const event of items) {
    const row = document.createElement('tr');
    for (const col of columns) {
      const td = document.createElement('td');
      td.className = col.class || '';
      if (col.class === 'source') {
        const tag = document.createElement('span');
        tag.className = 'tag';
        tag.textContent = col.read(event);
        td.append(tag);
      } else td.textContent = col.read(event);
      row.append(td);
    }
    $('table-body').append(row);
  }
}

async function load() {
  const id = ++requestId;
  $('results').textContent = 'Загрузка…';
  $('prev').disabled = $('next').disabled = true;
  const options = {
    depth: $('include-depth').checked,
    type: $('include-type').checked,
    coordinates: $('include-coordinates').checked
  };
  // Динамически формируем selection set по выбранным колонкам.
  const query = `query Catalog($search: String, $source: SourceCode, $min: Float, $sort: Sort, $page: Int!, $size: Int!) {
  events(search: $search, source: $source, minMagnitude: $min, sort: $sort, page: $page, pageSize: $size) {
    total page pageSize
    items {
      id time magnitude ${options.depth ? 'depth' : ''} ${options.type ? 'magnitudeType' : ''}
      source { code }
      location { name ${options.coordinates ? 'coordinates { latitude longitude }' : ''} }
    }
  }
  sources { count source { code name website } }
}`;
  const variables = {
    search: $('search').value.trim() || null,
    source: $('source').value || null,
    min: $('magnitude').value === '' ? null : Number($('magnitude').value),
    sort: $('sort').value, page, size: pageSize
  };
  $('query').textContent = query + '\n\n' + JSON.stringify(variables, null, 2);
  try {
    const data = await gql(query, variables);
    if (id !== requestId) return; // поздний ответ старого запроса не заменит новый
    const { items, total } = data.events;
    const pages = Math.max(1, Math.ceil(total / pageSize));
    if (page > pages) { page = pages; return load(); }
    renderTable(items, options);
    sourceCards(data.sources);
    $('results').textContent = total
      ? `${(page - 1) * pageSize + 1}–${Math.min(page * pageSize, total)} из ${fmt.format(total)} событий`
      : '0 событий';
    $('page').textContent = page + ' / ' + pages;
    $('prev').disabled = page <= 1;
    $('next').disabled = page >= pages;
  } catch (error) {
    if (id === requestId) $('results').textContent = 'Не удалось загрузить: ' + error.message;
  }
}

$('filters').addEventListener('submit', event => { event.preventDefault(); page = 1; load(); });
for (const id of ['source', 'sort', 'include-depth', 'include-type', 'include-coordinates']) {
  $(id).addEventListener('change', () => { page = 1; load(); });
}
$('prev').addEventListener('click', () => { page--; load(); });
$('next').addEventListener('click', () => { page++; load(); });

// Mutation запускает сбор данных на сервере, не из браузера.
$('refresh').addEventListener('click', async () => {
  $('refresh').disabled = true;
  const status = $('import-status');
  status.hidden = false;
  status.textContent = 'Загрузка из трёх источников… Старый каталог доступен.';
  try {
    const { refreshCatalog: report } = await gql(`mutation {
      refreshCatalog { total results { source received ok message } }
    }`);
    status.textContent = report.results.map(r =>
      r.source + ': ' + (r.ok ? fmt.format(r.received) + ' записей получено' : 'ошибка — прежние данные сохранены (' + r.message + ')')
    ).join('\n') + '\nВсего в базе: ' + fmt.format(report.total);
    page = 1;
    load();
  } catch (error) {
    status.textContent = 'Ошибка: ' + error.message;
  } finally { $('refresh').disabled = false; }
});

load();
