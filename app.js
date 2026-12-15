import { apiBase } from './config.js';

const view = document.querySelector('#view');
const classLabels = { '4A': '4.A', '4B': '4.B' };
const params = new URLSearchParams(location.search);
const teacherMode = params.has('laerer');
const previewClass = teacherMode && Object.hasOwn(classLabels, params.get('tester')) ? params.get('tester') : null;
const previewTopic = params.get('emne');
const demoPupil = !teacherMode && params.get('test') === '25';
const currentInvitation = () => new URLSearchParams(location.hash.slice(1)).get('adgang');
let invitation = currentInvitation();
const role = teacherMode ? 'teacher' : 'student';
const tokenKey = `evaluering:${role}`;
const selectionKey = 'evaluering:selection';
const testKey = (classId, topic) => `evaluering:tester-25:v3:${classId}:${topic}`;
const practicePosition = -2;
const practiceKey = (session = token.slice(-16)) => `evaluering:practice:${session}`;
const roleLink = document.querySelector('#role-link');
const logout = document.querySelector('#logout');
const identity = document.querySelector('#identity');
const topicLabels = { broeker: 'Brøker', decimaler: 'Decimaler', 'trekanter-vinkler': 'Trekanter og vinkler', gange: 'Gange', tal: 'Tal' };
const topicAreas = [
  { id: 'broeker-decimaler', title: 'Brøker og decimaler', topics: ['broeker', 'decimaler'] },
  { id: 'trekanter-vinkler', title: topicLabels['trekanter-vinkler'], topics: ['trekanter-vinkler'] },
  { id: 'gange', title: topicLabels.gange, topics: ['gange'] },
  { id: 'tal', title: topicLabels.tal, topics: ['tal'] },
];
const danishNumber = new Intl.NumberFormat('da-DK');
const danishDate = new Intl.DateTimeFormat('da-DK', { dateStyle: 'short', timeStyle: 'short', timeZone: 'Europe/Copenhagen' });
let token = '';
let selectionToken = '';
try {
  if (!teacherMode && invitation && invitation !== sessionStorage.getItem('evaluering:student-invitation')) {
    sessionStorage.removeItem(tokenKey);
    sessionStorage.removeItem(selectionKey);
    sessionStorage.setItem('evaluering:student-invitation', invitation);
  }
  token = sessionStorage.getItem(tokenKey) ?? '';
  if (!teacherMode) selectionToken = sessionStorage.getItem(selectionKey) ?? '';
} catch { /* Browser storage may be disabled. */ }
let assessment;
let questions = [];
let questionGroups = [];
let position = 0;
let practiceReturn = 0;
let practiceAnswer = '';
let practiceHintCount = 0;
let speech;
let recording;
let pending = new Map();
let saveTimer;
let saving;
let moving = false;
let closed = false;
let teacherViewVersion = 0;

function node(tag, value = '', className = '') {
  const element = document.createElement(tag);
  element.textContent = value;
  if (className) element.className = className;
  return element;
}

function button(value, onClick, className = 'ui-button ui-button--secondary') {
  const element = node('button', value, className);
  element.type = 'button';
  element.addEventListener('click', onClick);
  return element;
}

function mount(content) {
  view.replaceChildren(content);
  view.removeAttribute('aria-busy');
}

function template(id) {
  return document.querySelector(`#${id}`).content.cloneNode(true);
}

function message(element, value, isError = false) {
  if (!element) return;
  element.textContent = value;
  element.hidden = !value;
  element.classList.toggle('is-error', isError);
}

async function request(path, { method = 'GET', body, authenticated = true, authToken = token } = {}) {
  if (!apiBase && location.hostname.endsWith('.github.io')) {
    throw new Error('Evalueringen er ikke tilsluttet endnu. Spørg din lærer.');
  }
  const headers = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (authenticated && authToken) headers.Authorization = `Bearer ${authToken}`;
  let response;
  try {
    response = await fetch(`${apiBase}/api/${path}`, {
      method, headers, body: body === undefined ? undefined : JSON.stringify(body), cache: 'no-store',
    });
  } catch {
    throw new Error('Der er ingen forbindelse lige nu. Prøv igen om lidt.');
  }
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(data.message || data.error || 'Der gik noget galt. Prøv igen om lidt.');
    error.status = response.status;
    throw error;
  }
  return data;
}

function setToken(next) {
  token = next;
  try {
    if (next) sessionStorage.setItem(tokenKey, next);
    else sessionStorage.removeItem(tokenKey);
  } catch { /* The current tab can still use its active session. */ }
  updateAccountControls();
  if (!next) identity.hidden = true;
}

function setSelectionToken(next) {
  selectionToken = next;
  try {
    if (next) sessionStorage.setItem(selectionKey, next);
    else sessionStorage.removeItem(selectionKey);
  } catch { /* The current tab can still use its active session. */ }
  updateAccountControls();
}

function updateAccountControls() {
  const signedIn = Boolean(token || selectionToken);
  logout.hidden = !signedIn;
  roleLink.hidden = signedIn;
}

if (teacherMode) {
  roleLink.textContent = 'Elev';
  roleLink.href = './';
}
if (previewClass) logout.textContent = 'Til lærerpanelet';

window.addEventListener('hashchange', () => {
  if (teacherMode || invitation === currentInvitation()) return;
  if (token || selectionToken) {
    location.reload();
    return;
  }
  invitation = currentInvitation();
  showLogin();
});

logout.addEventListener('click', async () => {
  if (moving) return;
  if (previewClass) {
    stopSpeech();
    location.search = '?laerer';
    return;
  }
  if (!teacherMode && pending.size && !closed) {
    moving = true;
    const saved = await flushAnswers();
    moving = false;
    if (!saved) return;
  }
  stopSpeech();
  clearTimeout(saveTimer);
  pending.clear();
  if (!teacherMode) setSelectionToken('');
  setToken('');
  showLogin();
});

function showLogin(initialMessage = '') {
  const screen = template(`${role}-login`);
  const form = screen.querySelector('form');
  const notice = form.querySelector('.message');
  const start = form.querySelector('button');
  if (demoPupil) {
    screen.querySelector('h1').textContent = 'Testelev A25';
    screen.querySelector('.welcome-copy p').textContent = 'Brug A25 til at prøve at svare, aflevere og se resultatet.';
    form.elements.code.value = 'A25';
  } else if (!teacherMode && !invitation) {
    screen.querySelector('.welcome-copy p').textContent = 'Skriv din elevkode og klassekoden fra din lærer.';
    form.querySelector('label[for="class-code"]').hidden = false;
    form.elements.classCode.hidden = false;
    form.elements.classCode.disabled = false;
  }
  message(notice, initialMessage, Boolean(initialMessage));
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    start.disabled = true;
    message(notice, 'Logger ind …');
    try {
      const body = Object.fromEntries(new FormData(form));
      if (!teacherMode) {
        body.invitation = currentInvitation();
        try { sessionStorage.setItem('evaluering:student-invitation', body.invitation ?? ''); } catch { /* Continue without storage. */ }
      }
      const { token: next, selectionToken: menu } = await request(`${role}/login`, {
        method: 'POST', body, authenticated: false,
      });
      if (!teacherMode) setSelectionToken(menu ?? '');
      setToken(next ?? '');
      form.reset();
      await openSession();
    } catch (error) {
      if (!teacherMode) setSelectionToken('');
      setToken('');
      message(notice, error.message, true);
    } finally {
      start.disabled = false;
    }
  });
  mount(screen);
  if (!teacherMode && !initialMessage) {
    request('status', { authenticated: false }).then((status) => {
      if (notice.textContent || start.disabled) return;
      if (!status.ready) message(notice, 'Evalueringen klargøres. Spørg din lærer.');
      else if (!status.classes.some((entry) => entry.open)) message(notice, 'Evalueringen er lukket lige nu.');
    }).catch((error) => {
      if (!notice.textContent && !start.disabled) message(notice, error.message, true);
    });
  }
}

async function openSession() {
  if (teacherMode && !previewClass) {
    await renderTeacher();
    return;
  }
  if (previewClass && !previewTopic) {
    renderTesterStart();
    return;
  }
  if (!teacherMode && !token && selectionToken) {
    await renderStudentMenu();
    return;
  }
  assessment = previewClass ? await openTestSession() : await request('student/session');
  identity.textContent = previewClass ? `Test nr. 25 · ${classLabels[previewClass]}` : assessment.isDemo ? 'Testelev A25' : '';
  identity.hidden = !identity.textContent;
  assessment.hints ??= {};
  pending = new Map();
  closed = !assessment.open;
  if (assessment.submitted || closed) {
    showEnd(assessment.submitted);
    return;
  }
  const groups = new Map();
  questions = assessment.sections.flatMap(({ topic, title, questions: items }) => {
    if (!groups.has(topic)) groups.set(topic, { topic, title: topicLabels[topic] ?? title, questions: [] });
    const group = groups.get(topic);
    const entries = items.map((item) => ({ ...item, topic }));
    group.questions.push(...entries);
    return entries;
  });
  questionGroups = [...groups.values()];
  position = questions.findIndex((question) => !assessment.answers[question.id]);
  practiceReturn = position;
  practiceAnswer = '';
  practiceHintCount = 0;
  const hasProgress = Object.keys(assessment.answers).length || Object.keys(assessment.hints).length;
  const progressKey = currentPracticeKey();
  let practiced = false;
  try { practiced = sessionStorage.getItem(progressKey) === 'done'; } catch { /* Continue without storage. */ }
  if (assessment.practice && !practiced && !hasProgress) position = practicePosition;
  renderAssessment(true);
}

async function renderStudentMenu() {
  const { runs } = await request('student/evaluations', { authToken: selectionToken });
  const panel = node('section', '', 'end-panel student-menu');
  const heading = node('h1', 'Vælg en evaluering');
  heading.tabIndex = -1;
  const notice = node('p', '', 'message');
  notice.setAttribute('role', 'status');
  notice.hidden = true;
  const choices = node('div', '', 'student-choices');
  for (const available of runs) {
    const choice = button('', async () => {
      if (moving) return;
      moving = true;
      choice.disabled = true;
      try {
        const { token: next } = await request('student/evaluations', {
          method: 'POST', authToken: selectionToken, body: { runId: available.id },
        });
        setToken(next);
        await openSession();
      } catch (error) {
        setToken('');
        if (error.status === 401) {
          setSelectionToken('');
          showLogin('Log ind igen for at fortsætte.');
        } else message(notice, error.message, true);
      } finally {
        moving = false;
        choice.disabled = false;
      }
    }, 'ui-button ui-button--secondary student-choice');
    choice.append(node('b', topicsTitle(available.topics)));
    if (available.submitted) choice.append(node('span', 'Afleveret'));
    choices.append(choice);
  }
  panel.append(heading, notice, runs.length ? choices : node('p', 'Evalueringerne er lukket lige nu.'));
  mount(panel);
  heading.focus();
}

async function returnToStudentMenu() {
  if (moving) return;
  moving = true;
  try {
    if (!closed && !await flushAnswers()) return;
    stopSpeech();
    setToken('');
    await renderStudentMenu();
  } catch (error) {
    setSelectionToken('');
    showLogin(error.message);
  } finally { moving = false; }
}

function currentPracticeKey() {
  return previewClass ? practiceKey(testKey(previewClass, previewTopic)) : practiceKey();
}

async function openTestSession() {
  const { sections, practice } = await request(`teacher/tester?topic=${encodeURIComponent(previewTopic)}`);
  let state;
  try { state = JSON.parse(sessionStorage.getItem(testKey(previewClass, previewTopic)) || '{}'); } catch { state = {}; }
  const hints = state?.hints ?? {};
  if (!state?.submitted) {
    const taskIds = new Set(sections.flatMap((section) => section.questions.map(({ id }) => id)));
    await Promise.all(Object.entries(hints).map(async ([id, previous]) => {
      if (!taskIds.has(id) || !previous?.some((hint) => !hint.visuals?.length)) return;
      try {
        ({ hints: hints[id] } = await request(`teacher/tester/hint/${encodeURIComponent(id)}/${previous.length}`));
      } catch { /* The saved explanation remains available for this visit. */ }
    }));
  }
  return { classId: previewClass, open: true, sections, practice, answers: state?.answers ?? {}, hints, score: state?.score, submitted: state?.submitted === true };
}

function saveTestAnswers() {
  const { answers, hints, submitted, score } = assessment;
  try { sessionStorage.setItem(testKey(previewClass, previewTopic), JSON.stringify({ answers, hints, submitted, score })); } catch { /* Continue in the current page. */ }
}

function showEnd(submitted) {
  stopSpeech();
  const panel = node('section', '', 'end-panel');
  const title = node('h1', previewClass ? 'Test nr. 25 er afsluttet' : submitted ? 'Dine svar er afleveret' : 'Evalueringen er lukket');
  title.tabIndex = -1;
  panel.append(title);
  if (previewClass) panel.append(node('p', 'Testbesvarelsen ligger i denne fane.'));
  else if (!submitted) panel.append(node('p', 'Spørg din lærer, hvornår du kan fortsætte.'));
  if (submitted && assessment.score) panel.append(scoreDetails(assessment.score));
  if (previewClass) panel.append(button('Vælg nyt testemne', () => { location.search = `?laerer&tester=${previewClass}`; }, 'ui-button'));
  else if (selectionToken) panel.append(button('Vælg en anden evaluering', returnToStudentMenu, 'ui-button'));
  else panel.append(button('Log ud', () => logout.click(), 'ui-button'));
  mount(panel);
  title.focus();
}

function scoreSummary(score) {
  return `${score.correct} af ${score.possible} rigtige · ${score.points} af ${score.maxPoints} point`;
}

function scoreDetails(score) {
  const area = node('section', '', 'score');
  const wrap = node('div', '', 'table-wrap');
  const table = node('table', '', 'round-table score-table');
  const header = table.createTHead().insertRow();
  for (const name of ['Opgave', 'Svar', 'Hjælp', 'Point']) {
    const column = node('th', name);
    column.scope = 'col';
    header.append(column);
  }
  const rows = table.createTBody();
  for (const item of score.items) {
    const row = rows.insertRow();
    const label = node('th', String(item.number));
    label.scope = 'row';
    row.append(label);
    const status = row.insertCell();
    const outcome = item.correct ? 'Rigtigt' : item.answered ? 'Forkert' : 'Intet svar';
    if (item.review) {
      const open = button(outcome, () => showReview(item), 'review-link');
      open.setAttribute('aria-label', `${outcome} · Se opgave ${item.number}`);
      open.setAttribute('aria-haspopup', 'dialog');
      status.append(open);
      row.classList.add('reviewable');
    } else {
      status.textContent = outcome;
    }
    status.classList.toggle('is-correct', item.correct);
    const hints = row.insertCell();
    hints.textContent = ['—', 'Hint 1', 'Hint 1 og 2'][item.hintsUsed] ?? '—';
    hints.classList.toggle('has-hints', item.hintsUsed > 0);
    row.insertCell().textContent = `${item.points}/${item.maxPoints}`;
  }
  wrap.append(table);
  area.append(node('h2', scoreSummary(score)));
  if (score.items.some((item) => item.review)) {
    area.append(node('p', 'Tryk på “Forkert” eller “Intet svar” for at se løsningen. Begge hints er gratis nu.', 'review-help'));
  }
  area.append(wrap);
  return area;
}

function showReview({ number, review }) {
  stopSpeech();
  const { question, answer, correctAnswer, hints } = review;
  const endpoint = previewClass ? 'teacher/tester' : 'student';
  const id = encodeURIComponent(question.id);
  const dialog = node('dialog', '', 'review-dialog');
  const header = node('div', '', 'review-heading');
  const title = node('h2', `Opgave ${number}`);
  title.id = 'review-title';
  dialog.setAttribute('aria-labelledby', title.id);
  header.append(title, button('Tilbage til resultatet', () => dialog.close()));
  const body = node('div', '', 'review-body');
  body.append(node('h3', question.prompt, 'prompt'));
  if (question.figure) body.append(drawFigure(question.figure));
  if (question.options?.length) {
    const choices = node('ul', '', 'review-choices');
    choices.setAttribute('aria-label', 'Svarmuligheder');
    for (const option of question.options) choices.append(node('li', option));
    body.append(choices);
  }
  body.append(audioControl('Læs opgaven højt', `${endpoint}/audio/${id}`, () => questionWords(question)));
  const answers = node('dl', '', 'review-answers');
  const own = node('div');
  own.append(node('dt', 'Dit svar'), node('dd', answer ?? 'Intet svar'));
  const solution = node('div');
  solution.append(node('dt', 'Rigtigt svar'), node('dd', correctAnswer));
  answers.append(own, solution);
  body.append(answers);
  for (const [index, hint] of hints.entries()) {
    const level = index + 1;
    body.append(renderHintCard(hint, level, `${endpoint}/hint-audio/${id}/${level}`));
  }
  dialog.append(header, body);
  dialog.addEventListener('close', () => {
    stopSpeech();
    dialog.remove();
  });
  view.append(dialog);
  dialog.showModal();
}

function activeAnswer(id) {
  return pending.has(id) ? pending.get(id) : assessment.answers[id];
}

function updateProgress() {
  const answered = questions.filter((question) => Boolean(activeAnswer(question.id))).length;
  const meter = view.querySelector('progress');
  if (!meter) return;
  meter.max = questions.length;
  meter.value = answered;
  const count = view.querySelector('#answered-count');
  count.textContent = `${answered} af ${questions.length}`;
  for (const [index, group] of questionGroups.entries()) {
    const selected = group.questions.filter((question) => Boolean(activeAnswer(question.id))).length;
    view.querySelectorAll('.section-count')[index].textContent = `${selected}/${group.questions.length}`;
  }
}

function setAnswer(id, value, delay) {
  pending.set(id, value.trim());
  updateProgress();
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => { void flushAnswers(); }, delay);
}

function flushAnswers() {
  clearTimeout(saveTimer);
  if (saving) return saving;
  if (!pending.size) return Promise.resolve(true);
  saving = (async () => {
    const notice = view.querySelector('.task-footer .message');
    message(notice, 'Gemmer svar …');
    try {
      while (pending.size) {
        const [questionId, value] = pending.entries().next().value;
        if (!previewClass) await request('student/answer', { method: 'PUT', body: { runId: assessment.runId, questionId, value } });
        if (value) assessment.answers[questionId] = value;
        else delete assessment.answers[questionId];
        if (pending.get(questionId) === value) pending.delete(questionId);
      }
      if (previewClass) saveTestAnswers();
      message(notice, 'Svar gemt');
      return true;
    } catch (error) {
      if (error.status === 401) {
        pending.clear();
        setToken('');
        showLogin('Log ind igen for at fortsætte.');
      } else if ([409, 423].includes(error.status)) {
        try { await openSession(); } catch { message(notice, error.message, true); }
      } else {
        message(notice, error.message, true);
      }
      return false;
    }
  })().finally(() => { saving = undefined; });
  return saving;
}

async function go(next) {
  if (moving || next === position) return;
  moving = true;
  const saved = await flushAnswers();
  moving = false;
  if (!saved) return;
  if (next === practicePosition) {
    practiceReturn = position === -1 ? questions.findIndex((question) => !activeAnswer(question.id)) : position;
    practiceAnswer = '';
    practiceHintCount = 0;
  }
  if (position === practicePosition) {
    try { sessionStorage.setItem(currentPracticeKey(), 'done'); } catch { /* Continue without storage. */ }
  }
  position = next;
  renderAssessment(true);
}

function renderAssessment(focus = false) {
  stopSpeech();
  const screen = template('assessment');
  const sidebar = screen.querySelector('nav');
  const task = questions[position];
  const isPractice = position === practicePosition && assessment.practice;
  const body = screen.querySelector('.task-body');
  const nav = screen.querySelector('.task-toolbar');
  const overviewLink = screen.querySelector('.overview-link');
  sidebar.append(node('h2', 'Dele af evalueringen', 'contents-heading'));
  if (assessment.practice) {
    const practiceLink = button('Spørgsmål 0 · Øveopgave', () => go(practicePosition), 'side-button');
    if (isPractice) practiceLink.setAttribute('aria-current', 'step');
    sidebar.append(practiceLink);
  }
  for (const group of questionGroups) {
    const first = questions.indexOf(group.questions[0]);
    const link = button('', () => go(first), 'side-button');
    link.append(node('b', group.title), node('span', '', 'section-count'));
    if (task?.topic === group.topic) link.setAttribute('aria-current', 'step');
    sidebar.append(link);
  }
  const summary = button('Samlet oversigt', () => go(-1), 'side-button overview');
  if (!task && !isPractice) summary.setAttribute('aria-current', 'page');
  sidebar.append(summary);
  if (selectionToken) sidebar.append(button('Vælg en anden evaluering', returnToStudentMenu, 'side-button'));
  if (isPractice) {
    nav.querySelector('.task-position').textContent = 'Spørgsmål 0';
    nav.querySelector('.previous').disabled = true;
    nav.querySelector('.next').addEventListener('click', () => go(practiceReturn));
    overviewLink.textContent = practiceReturn === 0 ? 'Fortsæt til spørgsmål 1' : 'Tilbage til evalueringen';
    overviewLink.addEventListener('click', () => go(practiceReturn));
    renderPractice(body);
  } else if (task) {
    const previous = nav.querySelector('.previous');
    const next = nav.querySelector('.next');
    previous.disabled = position === 0 && !assessment.practice;
    previous.addEventListener('click', () => go(position === 0 ? practicePosition : position - 1));
    next.addEventListener('click', () => go(position === questions.length - 1 ? -1 : position + 1));
    nav.querySelector('.task-position').textContent = `Opgave ${position + 1} af ${questions.length}`;
    overviewLink.addEventListener('click', () => go(-1));
    renderQuestion(body, task);
  } else {
    nav.hidden = true;
    overviewLink.hidden = true;
    renderOverview(body);
  }
  mount(screen);
  updateProgress();
  if (focus) view.querySelector('.prompt')?.focus();
}

function renderPractice(body) {
  const { question, hints } = assessment.practice;
  const endpoint = previewClass ? 'teacher/tester' : 'student';
  const id = encodeURIComponent(question.id);
  const title = node('h1', question.prompt, 'prompt');
  title.tabIndex = -1;
  const feedback = node('p', '', 'message practice-feedback');
  feedback.setAttribute('role', 'status');
  feedback.hidden = true;
  const answerField = renderOptions(question.options, practiceAnswer, (value) => {
    practiceAnswer = value;
    message(feedback, value === question.answer ? 'Rigtigt!' : 'Prøv et hint eller vælg igen.');
  });
  const help = node('section', '', 'task-help');
  const renderHelp = () => {
    help.replaceChildren(node('h2', 'Prøv de to hints'));
    for (let index = 0; index < practiceHintCount; index++) {
      help.append(renderHintCard(hints[index], index + 1, `${endpoint}/hint-audio/${id}/${index + 1}`));
    }
    if (practiceHintCount < hints.length) {
      help.append(button(`Vis hint ${practiceHintCount + 1}`, () => {
        stopSpeech();
        practiceHintCount++;
        renderHelp();
        help.querySelector('.hint-card:last-of-type h3')?.focus();
      }));
    }
  };
  renderHelp();
  body.append(
    node('p', 'Øveopgave · Uden point', 'task-kicker'),
    title,
    audioControl('Læs opgaven højt', `${endpoint}/audio/${id}`, () => questionWords(question)),
    answerField,
    feedback,
    help,
  );
}

function renderQuestion(body, task) {
  body.append(node('p', topicLabels[task.topic], 'task-kicker'));
  const title = node('h1', task.prompt, 'prompt');
  title.tabIndex = -1;
  body.append(title);
  const endpoint = previewClass ? 'teacher/tester' : 'student';
  body.append(audioControl('Læs opgaven højt', `${endpoint}/audio/${encodeURIComponent(task.id)}`, () => questionWords(task)));
  if (task.figure) body.append(drawFigure(task.figure));
  const value = activeAnswer(task.id) ?? '';
  if (task.options?.length) {
    body.append(renderOptions(task.options, value, (option) => setAnswer(task.id, option, 0)));
  } else {
    const field = node('label', 'Dit svar', 'answer-field');
    const input = node('input', '', 'number-answer');
    input.autocomplete = 'off';
    input.inputMode = 'decimal';
    input.maxLength = 32;
    input.value = value;
    input.addEventListener('input', () => setAnswer(task.id, input.value, 650));
    input.addEventListener('change', () => { void flushAnswers(); });
    field.append(input);
    body.append(field);
  }
  const help = node('section', '', 'task-help');
  renderHints(help, task);
  body.append(help);
}

function renderOptions(options, value, onAnswer) {
  const field = node('fieldset', '', 'task-options');
  field.append(node('legend', 'Vælg ét svar'));
  for (const option of options) {
    const label = node('label', '', 'option');
    const radio = node('input');
    radio.type = 'radio';
    radio.name = 'question-answer';
    radio.value = option;
    radio.checked = value === option;
    radio.addEventListener('change', () => onAnswer(option));
    label.append(radio, node('span', option));
    field.append(label);
  }
  return field;
}

function renderHints(area, task) {
  const hints = assessment.hints[task.id] ?? [];
  const id = encodeURIComponent(task.id);
  const endpoint = previewClass ? 'teacher/tester' : 'student';
  area.replaceChildren(node('h2', 'Brug for hjælp?'));
  for (const [index, hint] of hints.entries()) {
    const level = index + 1;
    area.append(renderHintCard(hint, level, `${endpoint}/hint-audio/${id}/${level}`));
  }
  const remaining = 5 - hints.length;
  area.append(node('p', `Et rigtigt svar giver ${remaining} point her.`, 'hint-points'));
  if (hints.length === 2) return;
  const level = hints.length + 1;
  const notice = node('p', '', 'message');
  notice.setAttribute('role', 'status');
  notice.hidden = true;
  const reveal = button(`Vis hint ${level} (koster 1 point)`, async () => {
    if (moving) return;
    moving = true;
    reveal.disabled = true;
    stopSpeech();
    try {
      const { hints: revealed } = previewClass
        ? await request(`${endpoint}/hint/${id}/${level}`)
        : await request(`${endpoint}/hint`, { method: 'POST', body: { runId: assessment.runId, questionId: task.id, level } });
      assessment.hints[task.id] = revealed;
      if (previewClass) saveTestAnswers();
      renderHints(area, task);
      area.querySelector('.hint-card:last-of-type h3')?.focus();
    } catch (error) {
      if (error.status === 401) {
        setToken('');
        showLogin('Log ind igen for at fortsætte.');
      } else if ([409, 423].includes(error.status)) {
        try { await openSession(); } catch { message(notice, error.message, true); }
      } else message(notice, error.message, true);
    } finally {
      moving = false;
      reveal.disabled = false;
    }
  });
  area.append(reveal, notice);
}

function renderHintCard(hint, level, audioPath) {
  const card = node('div', '', 'hint-card');
  const title = node('h3', level === 1 ? 'Hint 1 · Kom i gang' : 'Hint 2 · Se et eksempel');
  title.tabIndex = -1;
  card.append(title);
  if (hint.visuals?.length) {
    const visuals = node('div', '', 'hint-diagrams');
    for (const visual of hint.visuals) visuals.append(drawHintDiagram(visual));
    card.append(visuals);
  }
  card.append(audioControl(`Læs hint ${level} højt`, audioPath, () => hint.text), node('p', hint.text, 'hint-explanation'));
  return card;
}

function drawHintDiagram(data) {
  const figure = node('figure', '', `hint-diagram hint-diagram--${data.kind}`);
  if (data.alt) figure.setAttribute('aria-label', data.alt);
  if (data.label) figure.append(node('figcaption', data.label));

  if (data.kind === 'addition') figure.append(drawColumnAddition(data));
  if (data.kind === 'bars') {
    for (const { parts, shaded, label } of data.rows) {
      const row = node('div', '', 'hint-bar-row');
      if (label) row.append(node('span', label, 'hint-bar-label'));
      const bar = drawFractionBar(parts, shaded);
      bar.setAttribute('role', 'img');
      bar.setAttribute('aria-label', `${shaded} af ${parts} dele er farvet`);
      row.append(bar);
      figure.append(row);
    }
  }
  if (data.kind === 'line') {
    const line = node('div', '', 'number-line hint-number-line');
    for (let step = 0; step <= data.steps; step++) {
      const tick = node('i', '', `tick${data.marks?.includes(step) ? ' marked' : ''}`);
      const label = data.labels?.[step];
      if (label !== undefined) tick.append(node('span', String(label), 'hint-tick-label'));
      line.append(tick);
    }
    figure.append(line);
  }
  if (data.kind === 'dots') {
    const groups = node('div', '', 'hint-dot-groups');
    for (const [index, count] of data.groups.entries()) {
      const group = node('div', '', 'hint-dot-group');
      group.setAttribute('role', 'img');
      group.setAttribute('aria-label', `${count} prikker`);
      group.classList.toggle('is-accent', data.highlight?.includes(index) ?? false);
      for (let dot = 0; dot < count; dot++) group.append(node('i', '', 'hint-dot'));
      groups.append(group);
    }
    figure.append(groups);
  }
  if (data.kind === 'geometry') {
    const drawings = node('div', '', 'hint-geometries');
    for (const shape of data.figures) {
      const drawing = node('div');
      if (shape.alt) {
        drawing.setAttribute('role', 'img');
        drawing.setAttribute('aria-label', shape.alt);
      }
      drawing.append(drawGeometry(shape));
      drawings.append(drawing);
    }
    figure.append(drawings);
  }
  if (data.kind === 'equation') {
    for (const tokens of data.lines) {
      const row = node('div', '', 'hint-equation');
      for (const token of tokens) {
        if (typeof token === 'string') {
          row.append(node('span', token, token === '□' ? 'hint-empty' : ''));
          continue;
        }
        const fraction = node('span', '', 'hint-fraction');
        fraction.append(node('span', token.top), node('span', token.bottom));
        row.append(fraction);
      }
      figure.append(row);
    }
  }
  if (data.kind === 'table') {
    const table = node('table', '', 'hint-table');
    if (data.alt) table.setAttribute('aria-label', data.alt);
    const heading = table.createTHead().insertRow();
    for (const [index, column] of data.columns.entries()) {
      const cell = node('th', column, data.accent?.includes(index) ? 'is-accent' : '');
      cell.scope = 'col';
      heading.append(cell);
    }
    const body = table.createTBody();
    for (const row of data.rows) {
      const line = body.insertRow();
      for (const [index, value] of row.entries()) {
        const cell = line.insertCell();
        cell.textContent = value;
        cell.classList.toggle('is-accent', data.accent?.includes(index) ?? false);
      }
    }
    figure.append(table);
  }
  return figure;
}

function drawColumnAddition({ numbers, result, alt }) {
  const parts = [...numbers, result ?? ''].map((value) => value.split(','));
  const wholeWidth = Math.max(...parts.map(([whole]) => whole.length));
  const decimalsWidth = Math.max(...parts.map(([, decimals]) => decimals?.length ?? 0));
  const table = node('table', '', 'hint-addition');
  table.setAttribute('aria-label', alt ?? `${numbers.join(' plus ')} med kommaerne lige under hinanden${result ? `, facit ${result}` : ' og en tom svarlinje'}`);
  const body = table.createTBody();
  for (const [index, [whole, decimals = '']] of parts.entries()) {
    const row = body.insertRow();
    if (index === parts.length - 1) row.className = 'hint-sum';
    const values = [index === 1 ? '+' : '', ...whole.padStart(wholeWidth), ',', ...decimals.padEnd(decimalsWidth)];
    for (const [column, value] of values.entries()) {
      const cell = row.insertCell();
      cell.textContent = value;
      if (column === wholeWidth + 1) cell.className = 'hint-comma';
    }
  }
  return table;
}

function drawFractionBar(parts, shaded) {
  const bar = node('div', '', 'bar');
  if (parts === 100) bar.classList.add('hundred-grid');
  for (let part = 0; part < parts; part++) bar.append(node('i', '', part < shaded ? 'shaded' : ''));
  return bar;
}

function drawFigure(data) {
  const figure = node('figure', '', 'math-figure');
  if (data.kind === 'bar') {
    figure.setAttribute('aria-label', `En strimmel med ${data.parts} lige store felter. ${data.shaded} er farvet.`);
    const bar = drawFractionBar(data.parts, data.shaded);
    bar.setAttribute('aria-hidden', 'true');
    figure.append(bar);
  }
  if (data.kind === 'line') {
    const start = danishNumber.format(data.start);
    const end = danishNumber.format(data.end);
    const markedStep = Math.round((data.mark - data.start) * data.steps / (data.end - data.start));
    figure.setAttribute('aria-label', `Tallinje fra ${start} til ${end} med ${data.steps} lige store mellemrum. Mærket er ${markedStep} spring fra venstre.`);
    const line = node('div', '', 'number-line');
    const labels = node('div', '', 'tick-labels');
    line.setAttribute('aria-hidden', 'true');
    labels.setAttribute('aria-hidden', 'true');
    for (let step = 0; step <= data.steps; step++) line.append(node('i', '', `tick${step === markedStep ? ' marked' : ''}`));
    labels.append(node('span', start), node('span', end));
    figure.append(line, labels);
  }
  if (data.kind === 'geometry') {
    figure.setAttribute('aria-label', data.alt);
    figure.append(drawGeometry(data));
  }
  return figure;
}

function drawGeometry({ points, closed, angleVertex, labels = [], segments = [] }) {
  const canvas = node('canvas', '', 'geometry-figure');
  canvas.width = canvas.height = 320;
  canvas.setAttribute('aria-hidden', 'true');
  const context = canvas.getContext('2d');
  context.scale(3.2, 3.2);
  context.strokeStyle = '#57243d';
  context.fillStyle = '#f3e7ed';
  context.lineWidth = 1.5;
  context.lineCap = 'round';
  context.lineJoin = 'round';
  context.beginPath();
  context.moveTo(...points[0]);
  for (const point of points.slice(1)) context.lineTo(...point);
  if (closed) {
    context.closePath();
    context.fill();
  }
  context.stroke();
  for (const [start, end] of segments) {
    context.beginPath();
    context.moveTo(...start);
    context.lineTo(...end);
    context.stroke();
  }
  if (angleVertex !== undefined) {
    const [x, y] = points[angleVertex];
    const previous = points.at(angleVertex - 1);
    const next = points[(angleVertex + 1) % points.length];
    const start = Math.atan2(previous[1] - y, previous[0] - x);
    const end = Math.atan2(next[1] - y, next[0] - x);
    const sweep = (end - start + 3 * Math.PI) % (2 * Math.PI) - Math.PI;
    context.beginPath();
    context.arc(x, y, 14, start, start + sweep, sweep < 0);
    context.stroke();
  }
  context.font = '600 8px sans-serif';
  context.textAlign = 'center';
  context.textBaseline = 'middle';
  context.fillStyle = '#57243d';
  for (const { x, y, text } of labels) context.fillText(text, x, y);
  return canvas;
}

function stopSpeech() {
  if (recording) {
    recording.controller.abort();
    recording.player?.pause();
    if (recording.url) URL.revokeObjectURL(recording.url);
    recording.restore();
    recording = undefined;
  }
  if (!speech) return;
  const { restore } = speech;
  speech = undefined;
  window.speechSynthesis?.cancel();
  restore();
}

function audioControl(value, path, words) {
  const wrap = node('div');
  const notice = node('p', '', 'message listen-hint');
  notice.setAttribute('role', 'status');
  notice.hidden = true;
  const control = button(value, () => playAudio(path, words, control, notice), 'ui-button ui-button--secondary listen');
  control.prepend(template('speaker-icon'));
  wrap.append(control, notice);
  return wrap;
}

function questionWords(task) {
  const picture = task.figure?.kind === 'bar' ? '' : view.querySelector('.math-figure')?.getAttribute('aria-label');
  const options = task.options?.map((option) => option.replaceAll('/', ' over ').replace(/(\d),(\d)/g, '$1 komma $2'));
  return [task.speech || task.prompt, picture, options && `Svarmuligheder. ${options.join('. ')}.`].filter(Boolean).join(' ');
}

async function playAudio(path, words, control, notice) {
  const wasPlaying = recording?.control === control || speech?.control === control;
  stopSpeech();
  if (wasPlaying) return;
  const label = control.lastChild;
  const original = label.textContent;
  const restore = () => { label.textContent = original; };
  const current = { controller: new AbortController(), control, restore };
  recording = current;
  label.textContent = 'Stop oplæsning';
  message(notice, '');
  const fallback = () => {
    if (recording !== current) return;
    stopSpeech();
    readWithBrowser(words(), control, notice, restore);
  };
  try {
    const response = await fetch(`${apiBase}/api/${path}`, {
      headers: { Authorization: `Bearer ${token}` }, cache: 'no-store', signal: current.controller.signal,
    });
    if (!response.ok) throw new Error('Oplæsningen kunne ikke hentes.');
    const clip = await response.blob();
    if (recording !== current) return;
    current.url = URL.createObjectURL(clip);
    current.player = new Audio(current.url);
    current.player.addEventListener('ended', () => { if (recording === current) stopSpeech(); }, { once: true });
    current.player.addEventListener('error', fallback, { once: true });
    await current.player.play();
  } catch {
    fallback();
  }
}

function readWithBrowser(words, control, notice, restore) {
  const synth = window.speechSynthesis;
  const voices = synth?.getVoices() ?? [];
  const danishVoice = voices.find((voice) => /^da(?:-|_|$)/i.test(voice.lang));
  if (!synth || (voices.length && !danishVoice)) {
    message(notice, 'Denne enhed har ingen dansk oplæsning tilgængelig. Spørg din lærer om hjælp.', true);
    return;
  }
  const utterance = new SpeechSynthesisUtterance(words);
  utterance.lang = 'da-DK';
  utterance.rate = 0.78;
  if (danishVoice) utterance.voice = danishVoice;
  const current = { utterance, control, restore };
  speech = current;
  control.lastChild.textContent = 'Stop oplæsning';
  const reset = () => {
    if (speech !== current) return;
    speech = undefined;
    restore();
  };
  utterance.onend = reset;
  utterance.onerror = () => {
    if (speech === current) message(notice, 'Oplæsningen kunne ikke starte. Spørg din lærer om hjælp.', true);
    reset();
  };
  message(notice, '');
  synth.speak(utterance);
}

function renderOverview(body) {
  const title = node('h1', 'Samlet oversigt', 'prompt');
  title.tabIndex = -1;
  const saved = questions.filter((question) => Boolean(activeAnswer(question.id))).length;
  const groups = node('div', '', 'overview-groups');
  body.append(title, node('p', `Du har svaret på ${saved} af ${questions.length} opgaver.`, 'submit-summary'), groups);
  for (const { title: groupTitle, questions: items } of questionGroups) {
    const group = node('section', '', 'overview-group');
    const links = node('div', '', 'question-buttons');
    group.append(node('h3', groupTitle), links);
    for (const question of items) {
      const index = questions.indexOf(question);
      const answered = Boolean(activeAnswer(question.id));
      const link = button(String(index + 1), () => go(index));
      link.classList.toggle('has-answer', answered);
      link.setAttribute('aria-label', `Opgave ${index + 1}, ${answered ? 'besvaret' : 'mangler svar'}`);
      links.append(link);
    }
    groups.append(group);
  }
  const confirm = node('div');
  const submit = button('Aflevér evaluering', () => {
    submit.hidden = true;
    confirm.hidden = false;
    confirm.querySelector('button').focus();
  }, 'ui-button');
  submit.disabled = saved === 0;
  confirm.hidden = true;
  const yes = button('Ja, aflevér', async () => {
    if (moving) return;
    moving = true;
    yes.disabled = true;
    try {
      if (!await flushAnswers()) return;
      if (previewClass) {
        const levels = Object.fromEntries(Object.entries(assessment.hints).map(([id, hints]) => [id, hints.length]));
        const { score } = await request(`teacher/tester/score?topic=${encodeURIComponent(previewTopic)}`, {
          method: 'POST', body: { answers: assessment.answers, levels },
        });
        assessment.score = score;
        assessment.submitted = true;
        saveTestAnswers();
      } else {
        const { score } = await request('student/submit', { method: 'POST', body: { runId: assessment.runId } });
        assessment.score = score ?? (await request('student/session')).score;
      }
      showEnd(true);
    } catch (error) {
      if (error.status === 401) {
        setToken('');
        showLogin('Log ind igen for at fortsætte.');
      } else if ([409, 423].includes(error.status)) {
        try { await openSession(); } catch { message(view.querySelector('.task-footer .message'), error.message, true); }
      } else {
        message(view.querySelector('.task-footer .message'), error.message, true);
      }
    } finally {
      moving = false;
      yes.disabled = false;
    }
  }, 'ui-button');
  const back = button('Gå tilbage', () => {
    confirm.hidden = true;
    submit.hidden = false;
    submit.focus();
  });
  confirm.append(node('p', saved === questions.length ? 'Er du klar til at aflevere?' : `Der mangler ${questions.length - saved} svar. Vil du aflevere alligevel?`, 'submit-summary'), yes, ' ', back);
  body.append(submit, confirm);
}

const date = (value) => value ? danishDate.format(new Date(value)) : '—';

function showTopicPicker() {
  const field = node('fieldset');
  field.append(node('legend', 'Vælg emne'));
  const fractionChoices = node('fieldset', '', 'topic-options');
  fractionChoices.append(node('legend', 'Med i runden'));
  let selected = topicAreas[0];
  for (const area of topicAreas) {
    const label = node('label');
    const radio = node('input');
    radio.type = 'radio';
    radio.name = 'area';
    radio.value = area.id;
    radio.checked = area === selected;
    radio.addEventListener('change', () => {
      selected = area;
      fractionChoices.hidden = area !== topicAreas[0];
    });
    label.append(radio, area.title);
    field.append(label);
  }
  for (const topic of topicAreas[0].topics) {
    const label = node('label');
    const option = node('input');
    option.type = 'checkbox';
    option.value = topic;
    option.checked = true;
    label.append(option, topicLabels[topic]);
    fractionChoices.append(label);
  }
  field.append(fractionChoices);
  return {
    element: field,
    topics: () => selected !== topicAreas[0] ? selected.topics : Array.from(fractionChoices.querySelectorAll('input:checked'), (input) => input.value),
  };
}

function renderTesterStart() {
  const panel = node('section', '', 'end-panel teacher-class');
  const title = node('h1', `Test nr. 25 · ${classLabels[previewClass]}`);
  const form = node('form');
  const picker = showTopicPicker();
  const start = node('button', 'Start test', 'ui-button');
  const notice = node('p', '', 'message');
  notice.setAttribute('role', 'status');
  start.type = 'submit';
  form.append(picker.element, start, notice);
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const selected = picker.topics();
    if (!selected.length) { message(notice, 'Vælg mindst ét delemne.', true); return; }
    const topic = selected.length === 2 ? topicAreas[0].id : selected[0];
    try {
      const sessionKey = testKey(previewClass, topic);
      sessionStorage.removeItem(sessionKey);
      sessionStorage.removeItem(practiceKey(sessionKey));
    } catch { /* The tester can still open. */ }
    location.search = `?laerer&tester=${previewClass}&emne=${topic}`;
  });
  panel.append(title, form);
  mount(panel);
}

function topicsTitle(topics) {
  return topics.length === 2 ? topicAreas[0].title : topicLabels[topics[0]];
}

async function copyRoundLink(invitation, card, notice, isDemo = false) {
  const url = new URL('./', location.href);
  url.search = isDemo ? '?elev&test=25' : '?elev';
  url.hash = `adgang=${invitation}`;
  try {
    await navigator.clipboard.writeText(url.href);
    message(notice, isDemo ? 'Det private testlink til A25 er kopieret.' : 'Elevlinket er kopieret. Del det med klassen.');
  } catch {
    let field = card.querySelector('.share-field');
    if (!field) {
      field = node('input', '', 'share-field');
      field.readOnly = true;
      card.append(field);
    }
    field.value = url.href;
    field.setAttribute('aria-label', isDemo ? 'Testlink til A25' : 'Elevlink');
    field.select();
    message(notice, isDemo ? 'Kopiér det markerede, private testlink til A25.' : 'Kopiér det markerede elevlink og del det med klassen.');
  }
}

async function renderTeacher() {
  const version = ++teacherViewVersion;
  const payload = await request('teacher/runs');
  if (version !== teacherViewVersion || !token) return false;
  const board = node('section', '', 'teacher-board');
  const heading = node('div', '', 'teacher-heading');
  const copy = node('div');
  copy.append(node('h1', 'Lærerpanel'), node('p', 'Sæt flueben ved de evalueringer, eleverne må åbne.'));
  const notice = node('p', '', 'message');
  notice.setAttribute('role', 'status');
  const download = button('Hent resultater', () => teacherAction(download, notice, exportResults));
  heading.append(copy, download);
  const cards = node('div', '', 'class-list');
  board.append(heading, notice, cards);
  for (const entry of payload.classes) cards.append(teacherClass(entry, notice));
  if (payload.runs.length) {
    const capacity = Object.fromEntries(payload.classes.map((entry) => [entry.classId, entry.capacity]));
    board.append(teacherScores(payload.runs), renderHistory(payload.runs, capacity));
  }
  mount(board);
  return true;
}

function teacherScores(runs) {
  const area = node('details', '', 'teacher-results');
  const notice = node('p', '', 'message');
  notice.setAttribute('role', 'status');
  const label = node('label', 'Vælg runde');
  const select = node('select');
  for (const run of runs) {
    const option = node('option', `${classLabels[run.classId]} · ${topicsTitle(run.topics)} · ${date(run.openedAt)}`);
    option.value = run.id;
    select.append(option);
  }
  label.append(select);
  const list = node('div');
  let loading = false;
  let results;
  function showSelected() {
    list.replaceChildren();
    const entries = results.filter((result) => result.runId === select.value);
    if (!entries.length) list.append(node('p', 'Ingen afleveringer i denne runde endnu.'));
    for (const result of entries) {
      const { score } = result;
      if (!score?.items) continue;
      const detail = node('details', '', 'pupil-score');
      const code = result.isDemo ? 'A25 · Testelev' : `${result.classId.slice(-1)}${Number(result.studentId)}`;
      detail.append(node('summary', `${code} · ${scoreSummary(score)}`), scoreDetails(score));
      list.append(detail);
    }
  }
  select.addEventListener('change', () => { if (results) showSelected(); });
  area.addEventListener('toggle', async () => {
    if (!area.open || loading) return;
    loading = true;
    message(notice, 'Henter resultater …');
    try {
      ({ results } = await request('teacher/export'));
      showSelected();
      message(notice, '');
    } catch (error) {
      if (error.status === 401) {
        setToken('');
        showLogin('Log ind igen for at fortsætte.');
      } else message(notice, error.message, true);
    } finally { loading = false; }
  });
  area.append(node('summary', 'Se resultater'), label, notice, list);
  return area;
}

function teacherClass({ classId, capacity, classInvitation, classCode, evaluations }, notice) {
  const card = node('section', '', 'teacher-class');
  const heading = node('div', '', 'class-heading');
  const openCount = evaluations.filter(({ latest }) => latest?.open).length;
  heading.append(node('h2', classLabels[classId]), node('span', `${openCount} åbne`, `round-status${openCount ? ' open' : ''}`));
  const controls = node('div', '', 'class-actions');
  controls.append(button('Kopiér elevlink', () => copyRoundLink(classInvitation, card, notice)));
  controls.append(button('Prøv som nr. 25', () => {
    location.search = `?laerer&tester=${classId}`;
  }));
  const list = node('div', '', 'evaluation-list');
  for (const area of topicAreas) {
    const evaluation = evaluations.find(({ areaId }) => areaId === area.id);
    list.append(teacherEvaluation(area, evaluation?.latest, classId, capacity, notice));
  }
  card.append(heading, node('p', `${capacity} elevnumre`));
  if (classCode) {
    const code = node('details', '', 'class-access-code');
    code.setAttribute('name', 'klassekoder');
    code.append(node('summary', 'Vis klassekode'), node('strong', classCode));
    card.append(code);
  }
  card.append(list, controls);

  if (classId === '4A' && openCount) {
    const demoOptions = node('details');
    const demoControls = node('div', '', 'class-actions');
    for (const { areaId, latest } of evaluations) {
      if (!latest?.open) continue;
      const demo = button(topicsTitle(latest.topics), () => teacherAction(demo, notice, async () => {
        const { invitation } = await request(`teacher/demo-link?area=${encodeURIComponent(areaId)}`);
        await copyRoundLink(invitation, demoOptions, notice, true);
      }));
      demoControls.append(demo);
    }
    demoOptions.append(node('summary', 'Kopiér testlink til A25'), demoControls);
    card.append(demoOptions);
  }

  const options = node('details');
  const form = node('form');
  const picker = showTopicPicker();
  const start = node('button', 'Åbn ny runde', 'ui-button');
  start.type = 'submit';
  form.append(picker.element, start);
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const topics = picker.topics();
    if (!topics.length) { message(notice, 'Vælg mindst ét delemne.', true); return; }
    void teacherAction(start, notice, async () => {
      await request('teacher/runs', { method: 'POST', body: { classId, topics } });
      if (await renderTeacher()) message(view.querySelector('[role=status]'), `En ny runde er åben for ${classLabels[classId]}.`);
    });
  });
  options.append(node('summary', 'Opret en ny runde'), form);
  card.append(options);
  return card;
}

function teacherEvaluation(area, latest, classId, capacity, notice) {
  const row = node('section', '', 'evaluation-row');
  row.setAttribute('aria-label', area.title);
  const heading = node('div', '', 'evaluation-heading');
  const status = node('label', '', 'evaluation-toggle');
  const control = node('input');
  const original = Boolean(latest?.open);
  control.type = 'checkbox';
  control.id = `evaluation-${classId}-${area.id}`;
  control.checked = original;
  control.setAttribute('aria-label', `${area.title} åben for ${classLabels[classId]}`);
  status.append(control, node('span', original ? 'Åben' : 'Lukket'));
  heading.append(node('h3', area.title), status);
  row.append(heading);
  if (latest) {
    const name = topicsTitle(latest.topics);
    if (name !== area.title) row.append(node('p', name, 'evaluation-meta'));
    row.append(node('p', `${latest.submitted} af ${capacity} har afleveret · ${latest.started} er startet`, 'evaluation-meta'));
  }
  control.addEventListener('change', () => teacherAction(control, notice, async () => {
    const open = control.checked;
    try {
      await request('teacher/evaluations', { method: 'PUT', body: { classId, areaId: area.id, open } });
    } catch (error) {
      control.checked = original;
      throw error;
    }
    if (await renderTeacher()) {
      message(view.querySelector('[role=status]'), `${area.title} er ${open ? 'åben' : 'lukket'} for ${classLabels[classId]}.`);
      document.getElementById(control.id)?.focus();
    }
  }));
  return row;
}

function renderHistory(runs, capacities) {
  const area = node('section');
  const wrap = node('div', '', 'table-wrap');
  const table = node('table', '', 'round-table');
  const header = table.createTHead().insertRow();
  for (const name of ['Klasse', 'Emner', 'Åbnet', 'Status', 'Afleveret']) {
    const column = node('th', name);
    column.scope = 'col';
    header.append(column);
  }
  const rows = table.createTBody();
  for (const run of runs) {
    const row = rows.insertRow();
    for (const value of [classLabels[run.classId], topicsTitle(run.topics), date(run.openedAt), run.open ? 'Åben' : 'Lukket', `${run.submitted}/${capacities[run.classId]}`]) row.insertCell().textContent = value;
  }
  wrap.append(table);
  area.append(node('h2', 'Runder'), wrap);
  return area;
}

async function teacherAction(control, notice, action) {
  control.disabled = true;
  message(notice, 'Arbejder …');
  try {
    await action();
  } catch (error) {
    if (error.status === 401) {
      setToken('');
      showLogin('Log ind igen for at fortsætte.');
    } else message(notice, error.message, true);
  } finally { control.disabled = false; }
}

async function exportResults() {
  const result = await request('teacher/export');
  const file = new Blob([JSON.stringify(result)], { type: 'application/json' });
  const url = URL.createObjectURL(file);
  const link = node('a');
  link.href = url;
  link.download = `evaluering-resultater-${result.exportedAt.slice(0, 10)}.json`;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1_000);
  message(view.querySelector('[role=status]'), 'Resultatfilen er hentet.');
}

setToken(token);
if (token || selectionToken) {
  openSession().catch((error) => {
    if (error.status === 401) {
      if (!teacherMode) setSelectionToken('');
      setToken('');
    }
    showLogin(error.message);
  });
} else showLogin();
