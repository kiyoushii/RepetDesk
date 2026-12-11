export const categories = {
  study: "Учёба",
  work: "Работа",
  lesson: "Репетиторство",
  personal: "Личное"
};

const dayMs = 86_400_000;
const dayFormat = new Intl.DateTimeFormat("ru-RU", { weekday: "short", day: "numeric", month: "long", timeZone: "UTC" });
const weekFormat = new Intl.DateTimeFormat("ru-RU", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });

export function localDate(now = new Date()) {
  return [now.getFullYear(), now.getMonth() + 1, now.getDate()].map((part) => String(part).padStart(2, "0")).join("-");
}

function parseDate(date) {
  return new Date(date + "T00:00:00Z");
}

export function plusDays(date, count) {
  return new Date(parseDate(date).getTime() + count * dayMs).toISOString().slice(0, 10);
}

export function mondayOf(date) {
  return plusDays(date, -((parseDate(date).getUTCDay() + 6) % 7));
}

export function describeDate(date) {
  return dayFormat.format(parseDate(date));
}

export function describeWeek(monday) {
  return weekFormat.formatRange(parseDate(monday), parseDate(plusDays(monday, 6)));
}

export function timeText(minutes) {
  return String(Math.floor(minutes / 60)).padStart(2, "0") + ":" + String(minutes % 60).padStart(2, "0");
}

export function clockMinutes(now = new Date()) {
  return now.getHours() * 60 + now.getMinutes();
}

export function emptyPlan() {
  return { version: 1, events: [], exceptions: {}, paid: {}, students: [], groups: [] };
}

export function checkPlan(plan) {
  if (plan?.version !== 1 || !Array.isArray(plan.events) || !plan.exceptions || !plan.paid ||
      (plan.students !== undefined && !Array.isArray(plan.students)) ||
      (plan.groups !== undefined && !Array.isArray(plan.groups))) {
    throw new Error("Не удалось прочитать данные RepetDesk. Файл расписания сохранён.");
  }
  const students = plan.students ?? [];
  const rates = new Map(students.map((student) => [student.id, student.hourlyRate]));
  const events = plan.events.map((event) => fillLessonRates(event, rates));
  const templates = new Map(events.map((event) => [event.id, event]));
  const exceptions = Object.fromEntries(Object.entries(plan.exceptions).map(([key, edit]) =>
    [key, fillLessonRates(edit, rates, templates.get(key.split("/")[0]))]));
  return { ...plan, events, exceptions, students, groups: plan.groups ?? [] };
}

function fillLessonRates(fields, rates, template) {
  // Time-only moves inherit the lesson, including its saved rates.
  if (fields.category !== "lesson") return fields;
  if (fields.groupId) {
    const members = fields.members.map((member) => ({
      ...member, hourlyRate: member.hourlyRate ?? rates.get(member.studentId) ?? null
    }));
    return { ...fields, members };
  }
  const sameStudent = template?.studentId === fields.studentId;
  const rate = fields.hourlyRate ?? (sameStudent ? template?.hourlyRate : null) ?? rates.get(fields.studentId);
  return { ...fields, hourlyRate: rate ?? null };
}

export function eventKey(event) {
  return event.id + "/" + event.origin;
}

function occurrence(plan, template, origin) {
  if (origin < template.date || (template.until && origin >= template.until)) return null;
  const difference = (parseDate(origin) - parseDate(template.date)) / dayMs;
  if (difference && (!template.weekly || difference % 7 !== 0)) return null;
  const item = { ...template, date: origin, origin };
  const key = eventKey(item);
  const exception = plan.exceptions[key];
  if (exception?.cancelled) return null;
  const event = { ...item, ...exception };
  if (event.category !== "lesson") return event;
  const saved = plan.paid[key];
  const transfers = Array.isArray(saved) ? saved : [];
  const legacyPaid = saved === true;
  const roster = event.groupId ? event.members : [{ studentId: event.studentId || null, hourlyRate: event.hourlyRate }];
  const accounts = roster.map(({ studentId, hourlyRate }) => {
    const expected = Number.isInteger(hourlyRate) ? Math.round(hourlyRate * (event.to - event.from) / 60) : null;
    const entries = event.groupId ? transfers.filter((item) => item.studentId === studentId) : transfers;
    const received = entries.reduce((sum, item) => sum + item.amount, 0);
    return { studentId, hourlyRate, expected, received, transfers: entries,
      paid: legacyPaid || (expected === null ? received > 0 : received >= expected) };
  });
  return { ...event, accounts, transfers, legacyPaid, paid: accounts.every((account) => account.paid) };
}

export function occurrences(plan, from, to = from) {
  const scheduled = new Map();
  for (const template of plan.events) {
    let first = template.date;
    if (template.weekly && first < from) {
      const elapsedDays = (parseDate(from) - parseDate(first)) / dayMs;
      first = plusDays(first, Math.ceil(elapsedDays / 7) * 7);
    }
    for (let date = first; date <= to && (!template.until || date < template.until); date = plusDays(date, 7)) {
      const item = occurrence(plan, template, date);
      if (item && item.date >= from && item.date <= to) scheduled.set(eventKey(item), item);
      if (!template.weekly) break;
    }
  }
  for (const [key, exception] of Object.entries(plan.exceptions)) {
    if (!exception.date || exception.date < from || exception.date > to || scheduled.has(key)) continue;
    const [id, origin] = key.split("/");
    const template = plan.events.find((item) => item.id === id);
    const item = template && occurrence(plan, template, origin);
    if (item) scheduled.set(key, item);
  }
  return Array.from(scheduled.values()).sort((a, b) => a.date.localeCompare(b.date) || a.from - b.from || a.to - b.to);
}

export function finished(event, now = new Date()) {
  const today = localDate(now);
  return event.date < today || (event.date === today && event.to <= clockMinutes(now));
}

export function unpaidEvents(plan, now = new Date()) {
  if (!plan.events.length) return [];
  let first = localDate(now);
  for (const event of [...plan.events, ...Object.values(plan.exceptions)]) {
    if (event.date && event.date < first) first = event.date;
  }
  return occurrences(plan, first, localDate(now)).filter((event) => event.category === "lesson" && !event.paid && finished(event, now)).reverse();
}

export function financialSummary(plan, from, to) {
  let expected = 0;
  let received = 0;
  let unrated = 0;
  let legacy = 0;
  for (const event of occurrences(plan, from, to)) {
    if (event.category !== "lesson") continue;
    for (const account of event.accounts) {
      if (account.expected === null) unrated++;
      else expected += account.expected;
    }
    if (event.legacyPaid) legacy++;
  }
  for (const payment of Object.values(plan.paid)) {
    if (!Array.isArray(payment)) continue;
    for (const transfer of payment) {
      if (transfer.date >= from && transfer.date <= to) received += transfer.amount;
    }
  }
  return { expected, received, unrated, legacy };
}

export function freeSlots(plan, event, date, start = 9 * 60, end = 21 * 60, now = new Date()) {
  const today = localDate(now);
  if (date < today) return [];
  const duration = event.to - event.from;
  const events = occurrences(plan, date);
  const after = date === today ? Math.max(start, clockMinutes(now) + 1) : start;
  const choices = [];
  for (let from = Math.ceil(after / 30) * 30; from + duration <= end; from += 30) {
    const to = from + duration;
    if (events.every((item) => item.to <= from || item.from >= to)) choices.push({ date, from, to });
  }
  return choices;
}

function validDate(date) {
  if (typeof date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
  const value = parseDate(date);
  return Number.isFinite(value.getTime()) && value.toISOString().slice(0, 10) === date;
}

function checkTime({date, from, to}) {
  if (!validDate(date) || !Number.isInteger(from) || !Number.isInteger(to) || from < 0 || from >= to || to > 1440) {
    throw new Error("Укажи дату и время окончания позже начала.");
  }
}

function hourlyRate(value) {
  if (value == null) return null;
  if (!Number.isSafeInteger(value) || value < 0 || value > 100_000_000) {
    throw new Error("Проверь почасовую ставку.");
  }
  return value;
}

function eventFields(data, plan) {
  checkTime(data);
  const title = typeof data.title === "string" ? data.title.trim() : "";
  if (!title || title.length > 100) throw new Error("Укажи название до 100 символов.");
  if (!Object.hasOwn(categories, data.category)) throw new Error("Выбери категорию.");
  const groupId = data.category === "lesson" ? data.groupId || null : null;
  let members = [];
  if (groupId) {
    const group = plan.groups.find((item) => item.id === groupId);
    if (!group || data.studentId) throw new Error("Выбери группу или одного ученика.");
    const roster = data.members ?? group.studentIds.map((id) => ({
      studentId: id, hourlyRate: plan.students.find((student) => student.id === id)?.hourlyRate
    }));
    validateRoster(roster.map((item) => item.studentId), plan.students);
    members = roster.map((member) => ({
      studentId: member.studentId,
      hourlyRate: hourlyRate(member.hourlyRate ?? plan.students.find((student) => student.id === member.studentId)?.hourlyRate)
    }));
  }
  const studentId = data.category === "lesson" ? data.studentId || null : null;
  const student = plan.students.find((item) => item.id === studentId);
  if (studentId && !student) throw new Error("Выбранный ученик не найден.");
  const rate = data.category === "lesson" ? hourlyRate(data.hourlyRate ?? student?.hourlyRate) : null;
  return { title, category: data.category, date: data.date, from: data.from, to: data.to, studentId, groupId, members, hourlyRate: groupId ? null : rate };
}

function validateRoster(ids, students) {
  if (!Array.isArray(ids) || !ids.length || new Set(ids).size !== ids.length ||
      ids.some((id) => !students.some((student) => student.id === id))) {
    throw new Error("Выбери участников из списка учеников.");
  }
}

export function changePlan(plan, command, makeId, now = new Date()) {
  const next = structuredClone(checkPlan(plan));
  if (command.type === "create") {
    next.events.push({ id: makeId(), ...eventFields(command.event, next), weekly: command.event.weekly === true });
    return next;
  }
  if (command.type === "saveStudent") {
    const name = typeof command.name === "string" ? command.name.trim() : "";
    const notes = typeof command.notes === "string" ? command.notes.trim() : "";
    if (!name || name.length > 100 || notes.length > 4000) throw new Error("Проверь имя и заметку ученика.");
    const rate = hourlyRate(command.hourlyRate);
    if (!command.id) next.students.push({ id: makeId(), name, notes, hourlyRate: rate });
    else {
      const student = next.students.find((item) => item.id === command.id);
      if (!student) throw new Error("Ученик не найден.");
      Object.assign(student, { name, notes, hourlyRate: rate });
    }
    return checkPlan(next);
  }

  if (command.type === "saveGroup") {
    const name = command.name?.trim();
    if (!name || name.length > 100) throw new Error("Укажи название группы до 100 символов.");
    validateRoster(command.studentIds, next.students);
    const fields = { name, studentIds: [...command.studentIds] };
    if (command.id) {
      const group = next.groups.find((item) => item.id === command.id);
      if (!group) throw new Error("Группа не найдена.");
      Object.assign(group, fields);
    } else next.groups.push({ id: makeId(), ...fields });
    return next;
  }

  const template = next.events.find((event) => event.id === command.id);
  const event = template && validDate(command.origin) && occurrence(plan, template, command.origin);
  if (!event) throw new Error("Занятие или событие больше не найдено.");
  const key = eventKey(event);
  switch (command.type) {
    case "edit": {
      const fields = eventFields(command.event, next);
      if (event.legacyPaid || event.transfers?.length) {
        const changedPayer = fields.studentId !== (event.studentId || null) || fields.groupId !== (event.groupId || null);
        const removedPayer = event.groupId && event.transfers.some((entry) =>
          !fields.members.some((member) => member.studentId === entry.studentId));
        if (fields.category !== "lesson" || changedPayer || removedPayer) {
          throw new Error("У занятия есть оплата. Сначала исправь запись о переводе.");
        }
      }
      if (!template.weekly && command.event.weekly) {
        Object.assign(template, fields, { weekly: true });
        delete next.exceptions[key];
        const newKey = eventKey({ id: template.id, origin: fields.date });
        if (newKey !== key && Object.hasOwn(next.paid, key)) {
          next.paid[newKey] = next.paid[key];
          delete next.paid[key];
        }
      } else next.exceptions[key] = fields;
      break;
    }
    case "move": {
      checkTime(command.slot);
      const { date, from, to } = command.slot;
      if (event.category !== "lesson" || to - from !== event.to - event.from) throw new Error("Проверь время переноса.");
      const occupied = occurrences(plan, date).some((item) => item.from < to && item.to > from);
      if (occupied || date < localDate(now) || (date === localDate(now) && from <= clockMinutes(now))) {
        throw new Error("Это окно уже недоступно. Выбери другое время.");
      }
      next.exceptions[key] = { ...next.exceptions[key], date, from, to };
      break;
    }
    case "payment":
      if (event.category !== "lesson") throw new Error("Оплата доступна для репетиторства.");
      if (event.transfers.length) throw new Error("Измени сохранённый перевод.");
      if (event.groupId) throw new Error("Укажи перевод конкретного участника.");
      if (command.paid) next.paid[key] = true;
      else delete next.paid[key];
      break;
    case "saveTransfer": {
      if (event.category !== "lesson") throw new Error("Оплата доступна для репетиторства.");
      const { amount, date } = command.transfer;
      if (!Number.isSafeInteger(amount) || amount <= 0 || amount > 2_400_000_000) throw new Error("Укажи сумму перевода больше нуля.");
      if (!validDate(date) || date > localDate(now)) throw new Error("Укажи фактическую дату перевода.");
      const studentId = event.groupId ? command.transfer.studentId : event.studentId || null;
      if (event.groupId && !event.members.some((member) => member.studentId === studentId)) {
        throw new Error("Выбери участника занятия.");
      }
      const transfers = next.paid[key] = Array.isArray(next.paid[key]) ? next.paid[key] : [];
      if (command.transfer.id) {
        const transfer = transfers.find((item) => item.id === command.transfer.id);
        if (!transfer || (event.groupId && transfer.studentId !== studentId)) throw new Error("Перевод не найден.");
        Object.assign(transfer, { amount, date });
      } else transfers.push({ id: makeId(), studentId, amount, date });
      break;
    }
    case "removeTransfer": {
      const transfers = next.paid[key];
      if (!Array.isArray(transfers) || !transfers.some((item) => item.id === command.transferId)) throw new Error("Перевод не найден.");
      next.paid[key] = transfers.filter((item) => item.id !== command.transferId);
      if (!next.paid[key].length) delete next.paid[key];
      break;
    }
    case "cancel":
      if (event.legacyPaid || event.transfers?.length) throw new Error("К занятию привязаны переводы. Проверь их перед удалением.");
      next.exceptions[key] = { cancelled: true };
      break;
    case "stop":
      if (!template.weekly) throw new Error("Это событие не повторяется.");
      {
        const until = plusDays(event.origin, 7);
        const hasLaterTransfer = Object.entries(next.paid).some(([saved, payment]) =>
          saved.startsWith(template.id + "/") && saved.slice(template.id.length + 1) >= until &&
          (payment === true || (Array.isArray(payment) && payment.length))
        );
        if (hasLaterTransfer) throw new Error("К будущим повторам привязаны переводы. Проверь их перед завершением серии.");
        template.until = until;
      }
      break;
    default:
      throw new Error("Действие не найдено.");
  }
  return next;
}

export function weeklyReminder(now = new Date()) {
  const next = new Date(now);
  next.setUTCHours(17, 0, 0, 0);
  next.setUTCDate(next.getUTCDate() + (7 - next.getUTCDay()) % 7);
  if (next <= now) next.setUTCDate(next.getUTCDate() + 7);
  const stamp = (date) => date.toISOString().replace(/[-:]|\.\d{3}/g, "");
  const end = new Date(next.getTime() + 15 * 60_000);
  return [
    "BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//RepetDesk//Weekly Planner//RU", "CALSCALE:GREGORIAN",
    "BEGIN:VEVENT", "UID:weekly-planning@repetdesk.local", "DTSTAMP:" + stamp(now),
    "DTSTART:" + stamp(next), "DTEND:" + stamp(end), "RRULE:FREQ=WEEKLY;BYDAY=SU",
    "SUMMARY:Запланировать неделю в RepetDesk", "TRANSP:TRANSPARENT",
    "BEGIN:VALARM", "TRIGGER:PT0M", "ACTION:DISPLAY", "DESCRIPTION:Заполни расписание на неделю",
    "END:VALARM", "END:VEVENT", "END:VCALENDAR", ""
  ].join("\r\n");
}
