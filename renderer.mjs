import {
  categories, clockMinutes, describeDate, describeWeek, emptyPlan, eventKey, financialSummary, finished,
  freeSlots, localDate, mondayOf, occurrences, plusDays, timeText, unpaidEvents
} from "./planner.mjs";
import { attachPicker, closePicker, readDate, readTime } from "./pickers.mjs";

const byId = (id) => document.getElementById(id);
const calendar = byId("calendar");
const panel = byId("panel");
const panelBody = byId("panel-body");
const dayNames = ["Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Вс"];
const colors = { study: "rdw-study", work: "rdw-work", lesson: "rdw-lesson", personal: "rd-personal" };
let plan = emptyPlan();
let activeDay = localDate();
let week = mondayOf(activeDay);
let view = "schedule";
let currentMinute;
let firstHour = 7;
let busy = false;
let ready = false;
let statusTimer;
let panelBack;

function element(tag, text, className) {
  const item = document.createElement(tag);
  if (text) item.textContent = text;
  if (className) item.className = className;
  return item;
}

function button(text, onClick, style = "") {
  const item = element("button", text, "rdw-button " + style);
  item.type = "button";
  item.addEventListener("click", onClick);
  return item;
}

const rubles = new Intl.NumberFormat("ru-RU", { style: "currency", currency: "RUB", minimumFractionDigits: 0, maximumFractionDigits: 2 });
const monthName = new Intl.DateTimeFormat("ru-RU", { month: "long", year: "numeric", timeZone: "UTC" });
const money = (kopecks) => rubles.format(kopecks / 100);
const studentName = (id) => plan.students.find((student) => student.id === id)?.name || "Занятие";

function moneyInput(input, kopecks) {
  input.pattern = "[0-9]+([.,][0-9]{1,2})?";
  input.title = "Сумма в рублях, например 1250 или 1250,50";
  input.value = kopecks == null ? "" : String(kopecks / 100).replace(".", ",");
}

function readMoney(input) {
  return input.value === "" ? null : Math.round(Number(input.value.replace(",", ".")) * 100);
}

function income(id, title, from, to) {
  const { expected, received, unrated, legacy } = financialSummary(plan, from, to);
  const actual = element("strong", money(received));
  actual.dataset.received = "";
  const card = byId(id);
  card.replaceChildren(element("h2", title), element("p", "По расписанию"), element("strong", money(expected)),
    element("p", "Перевели"), actual);
  card.title = "План по дате занятия, переводы по дате поступления";
  if (unrated || legacy) {
    const notes = [];
    if (unrated) notes.push("Без ставки: " + unrated);
    if (legacy) notes.push("Оплачено без суммы: " + legacy);
    card.append(element("small", notes.join(" · ")));
  }
}

function reference(event) {
  return { id: event.id, origin: event.origin };
}

function report(text = "", error = false) {
  const region = byId("status");
  region.textContent = text;
  region.hidden = !text;
  region.toggleAttribute("data-error", error);
  clearTimeout(statusTimer);
  if (text && !error) statusTimer = setTimeout(() => { region.hidden = true; }, 3500);
}

async function change(command, success) {
  if (busy || !ready) return false;
  busy = true;
  try {
    const result = await window.repet.change(command);
    if (result.error) {
      report(result.error, true);
      return false;
    }
    plan = result.plan;
    drawWeek();
    if (view === "payments") payments();
    report(success);
    return true;
  } catch {
    report("Не удалось сохранить изменение.", true);
    return false;
  } finally {
    busy = false;
  }
}

function showPanel(title) {
  closePicker();
  panelBack = null;
  byId("panel-title").textContent = title;
  panelBody.replaceChildren();
  panel.hidden = false;
}

function closePanel() {
  closePicker();
  panelBack = null;
  panel.hidden = true;
  panelBody.replaceChildren();
}

function goTo(date) {
  activeDay = date;
  week = mondayOf(date);
  drawWeek();
}

function switchView(name) {
  closePanel();
  view = name;
  document.querySelectorAll(".rd-view").forEach((section) => { section.hidden = section.id !== "view-" + name; });
  document.querySelectorAll("[data-view]").forEach((tab) => {
    if (tab.dataset.view === name) tab.setAttribute("aria-current", "page");
    else tab.removeAttribute("aria-current");
  });
  if (name === "students") students();
  if (name === "payments") payments();
}

function updateTime() {
  const now = new Date();
  const today = localDate(now);
  const minute = clockMinutes(now);
  const key = today + "/" + minute;
  if (currentMinute === key) return;
  const newDay = currentMinute && !currentMinute.startsWith(today + "/");
  const previousDate = currentMinute?.split("/")[0];
  currentMinute = key;
  if (newDay && activeDay === previousDate) {
    goTo(today);
    if (view === "payments") payments();
    return;
  }
  if (newDay || (mondayOf(today) === week && now.getHours() < firstHour)) drawWeek();
  drawClock(now);
  updatePayments(now);
  if (view === "payments") payments();
}

function drawClock(now) {
  const today = localDate(now);
  const minutes = clockMinutes(now);
  const time = timeText(minutes);
  const clock = byId("clock");
  clock.textContent = time;
  clock.dateTime = time;
  clock.setAttribute("aria-label", describeDate(today) + ", " + time + " по местному времени");
  const band = calendar.querySelector(".rdw-now-band");
  const label = calendar.querySelector(".rdw-now-time");
  if (band && label) {
    calendar.style.setProperty("--rdw-now-offset", (minutes / 60) - firstHour);
    label.textContent = time;
  }
}

function dayLayout(events) {
  const groups = [];
  let group;
  for (const event of events) {
    if (!group || event.from >= group.until) {
      group = { lanes: [], entries: [], until: event.to };
      groups.push(group);
    }
    let lane = group.lanes.findIndex((end) => end <= event.from);
    if (lane === -1) lane = group.lanes.length;
    group.lanes[lane] = event.to;
    group.entries.push({ event, lane });
    group.until = Math.max(group.until, event.to);
  }
  return groups.flatMap((group) => group.entries.map(({ event, lane }) => ({ event, lane, width: group.lanes.length })));
}

function drawEvent({ event, lane, width }) {
  const block = element("button", "", "rdw-event " + colors[event.category]);
  block.type = "button";
  block.dataset.key = eventKey(event);
  const range = timeText(event.from) + "–" + timeText(event.to);
  const long = event.to - event.from >= 90;
  block.classList.toggle("rdw-long", long);
  block.append(element("span", event.title), element("time", long ? range : timeText(event.from)));
  block.title = event.title + " · " + range;
  block.setAttribute("aria-label", event.title + ", " + describeDate(event.date) + ", " + range);
  block.style.setProperty("--rdw-offset", event.from / 60 - firstHour);
  block.style.setProperty("--rdw-duration", (event.to - event.from) / 60);
  block.style.setProperty("--rd-left", lane / width);
  block.style.setProperty("--rd-width", 1 / width);
  block.addEventListener("click", () => eventDetails(event));
  return block;
}

function drawWeek() {
  const now = new Date();
  const today = localDate(now);
  byId("week-range").textContent = describeWeek(week);
  const last = plusDays(week, 6);
  income("income-week", "За неделю", week, last);
  const monthStart = activeDay.slice(0, 7) + "-01";
  const monthEnd = plusDays(plusDays(monthStart, 31).slice(0, 7) + "-01", -1);
  income("income-month", monthName.format(new Date(monthStart + "T00:00:00Z")), monthStart, monthEnd);
  const scheduled = occurrences(plan, week, last);
  const includesToday = today >= week && today <= last;
  firstHour = scheduled.reduce((hour, event) => Math.min(hour, Math.floor(event.from / 60)), includesToday ? Math.min(7, now.getHours()) : 7);
  calendar.style.setProperty("--rdw-hours", 24 - firstHour);
  calendar.replaceChildren();

  const axis = element("div", "", "rdw-col");
  const scale = element("div", "", "rdw-track");
  for (let hour = firstHour; hour < 24; hour++) scale.append(element("time", timeText(hour * 60), "rdw-hour"));
  axis.append(element("div", "Время", "rdw-col-title"), scale);
  if (includesToday) {
    const label = element("time", "", "rdw-now-time");
    label.setAttribute("aria-hidden", "true");
    axis.append(label);
  }
  calendar.append(axis);

  for (const [index, day] of dayNames.entries()) {
    const date = plusDays(week, index);
    const isToday = date === today;
    const column = element("section", "", "rdw-col rdw-day");
    column.dataset.date = date;
    column.classList.toggle("rdw-weekend", index >= 5);
    column.classList.toggle("rdw-today", isToday);
    column.setAttribute("aria-label", describeDate(date));
    const heading = button(day, () => {
      goTo(date);
      eventForm(date);
    }, "rdw-col-title");
    heading.title = "Добавить событие · " + describeDate(date);
    heading.setAttribute("aria-label", heading.title);
    heading.append(element("span", String(Number(date.slice(-2)))));
    if (isToday) heading.setAttribute("aria-current", "date");
    const track = element("div", "", "rdw-track");
    const items = scheduled.filter((item) => item.date === date);
    for (const item of dayLayout(items)) track.append(drawEvent(item));
    track.addEventListener("dblclick", (event) => {
      if (event.target !== track) return;
      const ratio = (event.clientY - track.getBoundingClientRect().top) / track.clientHeight;
      const start = Math.floor((firstHour * 60 + (24 - firstHour) * 60 * ratio) / 30) * 30;
      eventForm(date, undefined, Math.min(start, 23 * 60));
    });
    column.append(heading, track);
    if (isToday) {
      const band = element("div", "", "rdw-now-band");
      band.setAttribute("aria-hidden", "true");
      column.append(band);
    }
    calendar.append(column);
  }
  const surface = calendar.closest(".rdw-calendar");
  surface.querySelector(".rd-empty")?.remove();
  if (ready && !scheduled.length) surface.append(element("p", "На этой неделе пока нет событий", "rd-empty"));
  drawClock(now);
  updatePayments(now);
}

function eventForm(date, event, start = 10 * 60) {
  if (!ready) return;
  showPanel(event ? "Изменить событие" : "Новое событие");
  panelBody.append(byId("event-form").content.cloneNode(true));
  const form = panelBody.querySelector("form");
  const { title, category, weekly, end, student } = form.elements;
  attachPicker(form.elements.date, { type: "date", initial: date });
  attachPicker(form.elements.start, { type: "time", initial: event?.from ?? start });
  attachPicker(end, { type: "time", initial: event?.to ?? start + 60, endOfDay: true });
  function recipientOptions() {
    student.replaceChildren(new Option("Не выбран", ""));
    for (const [label, items, prefix] of [["Ученики", plan.students, ""], ["Группы", plan.groups, "group:"]]) {
      const options = element("optgroup");
      options.label = label;
      for (const item of items) options.append(new Option(item.name, prefix + item.id));
      if (prefix) options.append(new Option("＋ Создать группу…", "new-group"));
      if (options.children.length) student.append(options);
    }
  }
  recipientOptions();
  const rate = form.elements["hourly-rate"];
  const memberBox = form.querySelector(".rd-member-rates");
  const memberList = memberBox.querySelector("div");
  let suggestedTitle = "";
  if (event) {
    title.value = event.title;
    category.value = event.category;
    student.value = event.groupId ? "group:" + event.groupId : event.studentId || "";
    weekly.checked = !!event.weekly;
    weekly.closest("label").hidden = !!event.weekly;
    if (event.weekly) form.prepend(element("p", "Изменения коснутся только этого повтора."));
  }
  function selectRecipient(initial = false) {
    const group = plan.groups.find((item) => "group:" + item.id === student.value);
    const card = plan.students.find((item) => item.id === student.value);
    moneyInput(rate, initial && event ? event.hourlyRate : card?.hourlyRate);
    memberList.replaceChildren();
    if (group) {
      const members = event?.groupId === group.id ? event.members : group.studentIds.map((id) =>
        ({ studentId: id, hourlyRate: plan.students.find((item) => item.id === id)?.hourlyRate }));
      for (const member of members) {
        const label = element("label", studentName(member.studentId));
        const input = element("input");
        input.dataset.member = member.studentId;
        input.inputMode = "decimal";
        input.placeholder = "Без ставки";
        moneyInput(input, member.hourlyRate);
        label.append(input);
        memberList.append(label);
      }
    }
    if (!initial && (!title.value || title.value === suggestedTitle)) {
      suggestedTitle = (group || card)?.name || "";
      title.value = suggestedTitle;
    }
    updateFields();
  }
  function updateFields() {
    const lesson = category.value === "lesson";
    const group = student.value.startsWith("group:");
    student.closest("label").hidden = !lesson;
    rate.closest("label").hidden = !lesson || group;
    rate.disabled = !lesson || group;
    memberBox.hidden = !lesson || !group;
    memberBox.disabled = memberBox.hidden;
  }
  let previousRecipient = student.value;
  student.addEventListener("change", () => {
    if (student.value !== "new-group") {
      previousRecipient = student.value;
      selectRecipient();
      return;
    }
    student.value = previousRecipient;
    const heading = byId("panel-title").textContent;
    function returnToEvent(group) {
      showPanel(heading);
      panelBody.append(form);
      recipientOptions();
      student.value = group ? "group:" + group.id : previousRecipient;
      if (group) selectRecipient();
      previousRecipient = student.value;
      student.focus();
    }
    groupForm(null, returnToEvent);
  });
  category.addEventListener("change", updateFields);
  selectRecipient(true);
  form.addEventListener("submit", async (submit) => {
    submit.preventDefault();
    const details = {
      title: title.value,
      category: category.value,
      date: readDate(form.elements.date.value),
      from: readTime(form.elements.start.value),
      to: readTime(end.value, true),
      studentId: student.value.startsWith("group:") ? null : student.value,
      groupId: student.value.startsWith("group:") ? student.value.slice(6) : null,
      members: Array.from(memberList.querySelectorAll("input"), (input) => ({ studentId: input.dataset.member, hourlyRate: readMoney(input) })),
      hourlyRate: readMoney(rate),
      weekly: weekly.checked
    };
    const command = event ? { type: "edit", ...reference(event), event: details } : { type: "create", event: details };
    if (await change(command, "Событие сохранено")) {
      goTo(details.date);
      closePanel();
    }
  });
  title.focus();
}

function addEventIdentity(event) {
  const details = element("div", "", "rd-details");
  details.append(
    element("h3", event.title),
    element("p", describeDate(event.date) + " · " + timeText(event.from) + "–" + timeText(event.to))
  );
  if (event.weekly) details.append(element("p", "Еженедельное событие"));
  const card = plan.students.find((student) => student.id === event.studentId);
  const group = plan.groups.find((item) => item.id === event.groupId);
  if (group) details.append(element("p", "Группа · " + group.name));
  if (card) details.append(element("p", "Ученик · " + card.name));
  panelBody.append(details);
}

function eventDetails(event) {
  showPanel(categories[event.category]);
  addEventIdentity(event);
  if (event.category === "lesson") {
    for (const account of event.accounts) {
      const box = element("section", "", "rd-account");
      const heading = element("div", "", "rd-account-title");
      const state = event.legacyPaid ? "Оплачено ранее" : account.paid ? "Оплачено" : account.received ? "Частично" : finished(event) ? "Ждёт оплаты" : "Предстоит";
      const badge = element("span", state, "rd-payment-state");
      badge.dataset.paid = String(account.paid);
      heading.append(element("strong", event.groupId ? studentName(account.studentId) : "Оплата занятия"), badge);
      box.append(heading);
      if (account.expected !== null) box.append(element("p", money(account.hourlyRate) + "/ч · за занятие " + money(account.expected)));
      else box.append(element("p", "Ставка не указана"));
      for (const entry of account.transfers) {
        const row = element("div", "", "rd-transfer-row");
        row.append(element("span", money(entry.amount) + " · " + describeDate(entry.date)),
          button("Изменить", () => transferForm(event, account, entry), "rd-link"));
        box.append(row);
      }
      if (account.received && account.expected > account.received) box.append(element("p", "Осталось " + money(account.expected - account.received)));
      if (event.legacyPaid) {
        box.append(element("p", "У старой отметки нет суммы и даты перевода."));
        box.append(button("Снять отметку", async () => {
          if (await change({ type: "payment", ...reference(event), paid: false }, "Отметка снята")) refreshDetails(event);
        }));
      }
      box.append(button(event.legacyPaid ? "Уточнить перевод" : "Добавить перевод", () => transferForm(event, account)));
      panelBody.append(box);
    }
    panelBody.append(button("Подобрать время для переноса", () => moveForm(event), "rdw-primary"));
  }
  panelBody.append(button("Изменить выбранное событие", () => eventForm(event.date, event)));
  if (event.weekly) {
    panelBody.append(button("Завершить повторение после этого события", () => {
      confirmAction(event, "Будущие повторения после этого события будут убраны из календаря.", "Завершить повторение", "stop");
    }));
  }
  panelBody.append(button("Удалить выбранное событие", () => {
    confirmAction(event, "Удалить это событие из расписания?", "Удалить", "cancel");
  }, "rd-danger"));
}

function refreshDetails(event) {
  if (view === "payments") payments();
  const updated = occurrences(plan, event.date).find((item) => eventKey(item) === eventKey(event));
  if (updated) eventDetails(updated);
  else closePanel();
}

function transferForm(event, account, entry) {
  showPanel(entry ? "Изменить перевод" : "Добавить перевод");
  addEventIdentity(event);
  if (event.groupId) panelBody.append(element("h3", studentName(account.studentId)));
  panelBody.append(byId("transfer-form").content.cloneNode(true));
  const form = panelBody.querySelector("form");
  const amount = form.elements["transfer-amount"];
  const date = form.elements["transfer-date"];
  const remaining = account.expected - account.received;
  moneyInput(amount, entry?.amount ?? (remaining > 0 ? remaining : null));
  attachPicker(date, { type: "date", initial: entry?.date ?? localDate() });
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const transfer = { id: entry?.id, studentId: account.studentId, amount: readMoney(amount), date: readDate(date.value) };
    if (await change({ type: "saveTransfer", ...reference(event), transfer }, "Перевод сохранён")) refreshDetails(event);
  });
  if (entry) panelBody.append(button("Удалить перевод", () => {
    showPanel("Удалить перевод?");
    panelBody.append(element("p", studentName(account.studentId) + " · " + money(entry.amount) + " · " + describeDate(entry.date)));
    panelBody.append(button("Удалить", async () => {
      if (await change({ type: "removeTransfer", ...reference(event), transferId: entry.id }, "Перевод удалён")) refreshDetails(event);
    }, "rd-danger"));
    panelBody.append(button("Назад", () => transferForm(event, account, entry)));
  }, "rd-danger"));
  panelBody.append(button("Назад к занятию", () => eventDetails(event), "rd-link"));
  amount.focus();
}

function confirmAction(event, prompt, label, type) {
  showPanel(label);
  addEventIdentity(event);
  panelBody.append(element("p", prompt));
  panelBody.append(button(label, async () => {
    if (await change({ type, ...reference(event) }, "Расписание обновлено")) {
      closePanel();
      if (view === "payments") payments();
    }
  }, "rd-danger"));
  panelBody.append(button("Назад", () => eventDetails(event)));
}

function moveForm(event) {
  showPanel("Перенос занятия");
  addEventIdentity(event);
  panelBody.append(byId("move-form").content.cloneNode(true));
  const form = panelBody.querySelector(".rd-move");
  const reply = panelBody.querySelector(".rdw-reply");
  const date = form.querySelector('[name="move-date"]');
  const min = form.querySelector('[name="min-time"]');
  const max = form.querySelector('[name="max-time"]');
  const chosen = new Map();
  const today = localDate();
  attachPicker(date, { type: "date", initial: event.date > today ? event.date : today, minimum: today });
  attachPicker(min, { type: "time", initial: 9 * 60 });
  attachPicker(max, { type: "time", initial: 21 * 60, endOfDay: true });
  const prepare = form.querySelector(".rd-prepare");
  const slotList = form.querySelector(".rd-slots");
  const picked = form.querySelector(".rd-selected");
  const agree = reply.querySelector("select");
  const message = reply.querySelector("textarea");
  const confirm = reply.querySelector(".rd-confirm");

  function redrawSlots() {
    slotList.replaceChildren();
    picked.replaceChildren();
    const selectedDate = readDate(date.value);
    const slots = selectedDate ? freeSlots(plan, event, selectedDate, readTime(min.value), readTime(max.value, true)) : [];
    for (const slot of slots) {
      const key = slot.date + "/" + slot.from;
      const choice = button(timeText(slot.from), () => {
        if (chosen.has(key)) chosen.delete(key);
        else if (chosen.size < 3) chosen.set(key, slot);
        redrawSlots();
        slotList.querySelector('[data-slot="' + slot.from + '"]')?.focus();
      });
      choice.dataset.slot = slot.from;
      choice.setAttribute("aria-pressed", String(chosen.has(key)));
      choice.disabled = chosen.size >= 3 && !chosen.has(key);
      slotList.append(choice);
    }
    if (!slots.length) slotList.append(element("p", "В выбранное время свободных окон нет."));
    if (!chosen.size) picked.append(element("p", "Выбери 2–3 окна. Можно предложить время в разные дни."));
    for (const [key, slot] of chosen) {
      picked.append(button(describeDate(slot.date) + " · " + timeText(slot.from) + " ×", () => {
        chosen.delete(key);
        redrawSlots();
      }));
    }
    prepare.disabled = chosen.size < 2;
  }

  [date, min, max].forEach((input) => input.addEventListener("input", redrawSlots));
  prepare.addEventListener("click", () => {
    const choices = Array.from(chosen.values()).sort((a, b) => a.date.localeCompare(b.date) || a.from - b.from);
    const labels = choices.map((slot) => describeDate(slot.date) + " в " + timeText(slot.from));
    message.value = "Привет! Какое время тебе подойдёт для переноса занятия?\n" + labels.map((label, index) => (index + 1) + ". " + label).join("\n");
    agree.replaceChildren(new Option("Выбрать время", ""));
    choices.forEach((slot, index) => agree.add(new Option(labels[index], slot.date + "/" + slot.from)));
    confirm.disabled = true;
    form.hidden = true;
    reply.hidden = false;
    reply.querySelector(".rd-copy").focus();
  });
  reply.querySelector(".rd-copy").addEventListener("click", async () => {
    await window.repet.copy(message.value);
    report("Текст скопирован");
  });
  reply.querySelector(".rd-return").addEventListener("click", () => {
    reply.hidden = true;
    form.hidden = false;
    prepare.focus();
  });
  agree.addEventListener("change", () => { confirm.disabled = agree.value === ""; });
  confirm.addEventListener("click", async () => {
    const slot = chosen.get(agree.value);
    if (!slot) return;
    if (await change({ type: "move", ...reference(event), slot }, "Занятие перенесено")) {
      goTo(slot.date);
      closePanel();
    }
  });
  redrawSlots();
}

function updatePayments(now = new Date()) {
  const count = unpaidEvents(plan, now).length;
  const badge = byId("payment-count");
  badge.textContent = count;
  badge.hidden = !count;
}

function payments() {
  const list = byId("payment-list");
  list.replaceChildren();
  const pending = unpaidEvents(plan);
  if (!pending.length) list.append(element("p", "Все проведённые занятия отмечены оплаченными."));
  for (const event of pending) {
    const row = element("article", "", "rd-list-row");
    const detail = element("div");
    detail.append(element("h3", event.title), element("p", describeDate(event.date) + " · " + timeText(event.from)));
    const waiting = event.accounts.filter((account) => !account.paid);
    if (event.groupId) detail.append(element("p", waiting.map((account) => studentName(account.studentId)).join(", ")));
    row.append(detail, button("Открыть оплаты", () => eventDetails(event)));
    list.append(row);
  }
}

function students() {
  const list = byId("student-list");
  list.replaceChildren();
  const today = localDate();
  const coming = occurrences(plan, today, plusDays(today, 55)).filter((event) => event.category === "lesson" && !finished(event));
  if (plan.groups.length) {
    list.append(element("h2", "Группы", "rd-section-title"));
    for (const group of plan.groups) {
      const row = element("article", "", "rd-list-row");
      const detail = element("div");
      detail.append(element("h3", group.name), element("p", group.studentIds.map(studentName).join(", ")));
      row.append(detail, button("Состав группы", () => groupForm(group)));
      list.append(row);
    }
    list.append(element("h2", "Ученики", "rd-section-title"));
  }
  for (const student of plan.students) {
    const row = element("article", "", "rd-list-row");
    const detail = element("div");
    detail.append(element("h3", student.name));
    if (student.hourlyRate != null) detail.append(element("p", money(student.hourlyRate) + "/ч"));
    const next = coming.find((event) => event.accounts.some((account) => account.studentId === student.id));
    if (next) detail.append(element("p", "Ближайшее занятие · " + describeDate(next.date) + " · " + timeText(next.from)));
    if (student.notes) detail.append(element("p", student.notes));
    row.append(detail, button("Открыть", () => studentForm(student)));
    list.append(row);
  }
  if (!plan.students.length) list.append(element("p", "Пока нет учеников. Добавь карточку, чтобы связывать с ней занятия."));
}

function groupForm(group, returnToEvent) {
  showPanel(group ? "Состав группы" : "Новая группа");
  if (returnToEvent) panelBack = () => returnToEvent();
  if (!plan.students.length) {
    panelBody.append(element("p", "Добавь первого ученика, чтобы включить его в группу."),
      button("Добавить ученика", () => studentForm(null, () => groupForm(group, returnToEvent)), "rdw-primary"));
    if (returnToEvent) panelBody.append(button("Назад к занятию", panelBack, "rd-link"));
    return;
  }
  panelBody.append(byId("group-form").content.cloneNode(true));
  const form = panelBody.querySelector("form");
  const name = form.elements["group-name"];
  name.value = group?.name || "";
  const roster = form.querySelector(".rd-roster div");
  for (const student of plan.students) {
    const row = element("label", "", "rd-check");
    const check = element("input");
    check.type = "checkbox";
    check.value = student.id;
    check.checked = group?.studentIds.includes(student.id) || false;
    row.append(check, element("span", student.name), element("small", student.hourlyRate == null ? "Без ставки" : money(student.hourlyRate) + "/ч"));
    roster.append(row);
  }
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const studentIds = Array.from(roster.querySelectorAll(":checked"), (item) => item.value);
    if (await change({ type: "saveGroup", id: group?.id, name: name.value, studentIds }, "Группа сохранена")) {
      if (returnToEvent) returnToEvent(plan.groups.at(-1));
      else {
        closePanel();
        students();
      }
    }
  });
  if (returnToEvent) panelBody.append(button("Назад к занятию", panelBack, "rd-link"));
  name.focus();
}

function studentForm(student, returnToGroup) {
  if (!ready) return;
  showPanel(student ? "Карточка ученика" : "Новый ученик");
  if (returnToGroup) panelBack = returnToGroup;
  panelBody.append(byId("student-form").content.cloneNode(true));
  const form = panelBody.querySelector("form");
  const name = form.elements["student-name"];
  const notes = form.elements["student-notes"];
  name.value = student?.name || "";
  notes.value = student?.notes || "";
  const rate = form.elements["student-rate"];
  moneyInput(rate, student?.hourlyRate);
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (await change({ type: "saveStudent", id: student?.id, name: name.value, notes: notes.value, hourlyRate: readMoney(rate) }, "Карточка сохранена")) {
      if (returnToGroup) returnToGroup();
      else {
        closePanel();
        students();
      }
    }
  });
  name.focus();
}

function reminder() {
  showPanel("Планирование недели");
  panelBody.append(element("p", "Каждое воскресенье в 20:00 по Москве."));
  panelBody.append(element("p", "Добавь повторяющееся событие в календарь, который синхронизируется с телефоном, и проверь уведомление на момент начала."));
  panelBody.append(button("Сохранить событие календаря", async () => {
    const result = await window.repet.reminder();
    if (result.error) report(result.error, true);
    else if (result.saved) report("Событие сохранено в файл .ics");
  }, "rdw-primary"));
}

byId("create").addEventListener("click", () => eventForm(activeDay));
byId("today").addEventListener("click", () => goTo(localDate()));
byId("previous").addEventListener("click", () => goTo(plusDays(activeDay, -7)));
byId("next").addEventListener("click", () => goTo(plusDays(activeDay, 7)));
byId("close").addEventListener("click", () => (panelBack ?? closePanel)());
for (const tab of document.querySelectorAll("[data-view]")) tab.addEventListener("click", () => switchView(tab.dataset.view));
byId("add-group").addEventListener("click", () => groupForm());
byId("add-student").addEventListener("click", () => studentForm());
byId("reminder").addEventListener("click", reminder);
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && !closePicker(true) && !panel.hidden) (panelBack ?? closePanel)();
});

try {
  const result = await window.repet.load();
  if (result.error) report(result.error, true);
  else {
    plan = result.plan;
    ready = true;
  }
} catch {
  report("Не удалось открыть приложение.", true);
}
byId("create").disabled = !ready;
byId("add-student").disabled = !ready;
byId("add-group").disabled = !ready;
drawWeek();
setInterval(updateTime, 1000);
document.addEventListener("visibilitychange", updateTime);
