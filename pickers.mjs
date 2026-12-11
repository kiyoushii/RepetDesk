import { localDate, mondayOf, plusDays, timeText } from "./planner.mjs";

const monthFormat = new Intl.DateTimeFormat("ru-RU", { month: "long", year: "numeric", timeZone: "UTC" });
const dateFormat = new Intl.DateTimeFormat("ru-RU", { dateStyle: "long", timeZone: "UTC" });
const weekdays = ["Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Вс"];
let active;

function node(tag, name, classes) {
  const item = document.createElement(tag);
  if (name) item.textContent = name;
  if (classes) item.className = classes;
  return item;
}

function action(label, callback, classes) {
  const item = node("button", label, classes);
  item.type = "button";
  item.addEventListener("click", callback);
  return item;
}

function utc(value) {
  return new Date(value + "T00:00:00Z");
}

export function readDate(value) {
  const parts = /^(\d{1,2})\.(\d{1,2})\.(\d{4})$/.exec(value.trim());
  const date = parts ? parts[3] + "-" + parts[2].padStart(2, "0") + "-" + parts[1].padStart(2, "0") : value.trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return "";
  const parsed = utc(date);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === date ? date : "";
}

export function readTime(value, endOfDay = false) {
  const parts = /^(\d{1,2}):(\d{2})$/.exec(value.trim());
  if (!parts) return NaN;
  const hour = Number(parts[1]);
  const minute = Number(parts[2]);
  if (hour === 24 && minute === 0 && endOfDay) return 1440;
  return hour < 24 && minute < 60 ? hour * 60 + minute : NaN;
}

export function closePicker(restore = false) {
  if (!active) return false;
  active.popup.remove();
  active.trigger.setAttribute("aria-expanded", "false");
  if (restore) active.trigger.focus();
  active = undefined;
  return true;
}

function place() {
  const anchor = active.trigger.parentElement.getBoundingClientRect();
  const popup = active.popup;
  const left = Math.max(8, Math.min(anchor.left, window.innerWidth - popup.offsetWidth - 8));
  const below = anchor.bottom + 5;
  const above = anchor.top - popup.offsetHeight - 5;
  const topEdge = document.querySelector(".rd-titlebar").getBoundingClientRect().bottom + 5;
  popup.style.left = left + "px";
  popup.style.top = (below + popup.offsetHeight <= window.innerHeight - 8 ? below : Math.max(topEdge, above)) + "px";
}

function arrow(label, forward, callback) {
  const item = action("", callback, "rd-arrow" + (forward ? " rd-arrow-next" : ""));
  item.setAttribute("aria-label", label);
  item.append(node("span"));
  return item;
}

function calendarPicker(popup, current, minimum, select) {
  const today = localDate();
  let month = (current || today).slice(0, 7) + "-01";

  function draw(focusIndex) {
    const header = node("div", "", "rd-picker-head");
    const arrows = node("div", "", "rd-week-arrows");
    for (const shift of [-1, 1]) {
      arrows.append(arrow(shift < 0 ? "Предыдущий месяц" : "Следующий месяц", shift > 0, () => {
        const date = utc(month);
        date.setUTCMonth(date.getUTCMonth() + shift);
        month = date.toISOString().slice(0, 10);
        draw(shift < 0 ? 0 : 1);
      }));
    }
    header.append(node("strong", monthFormat.format(utc(month))), arrows);
    const grid = node("div", "", "rd-picker-grid");
    for (const day of weekdays) grid.append(node("span", day, "rd-picker-dayname"));
    const start = mondayOf(month);
    let focusDate;
    for (let index = 0; index < 42; index++) {
      const date = plusDays(start, index);
      const choice = action(String(Number(date.slice(-2))), () => select(date));
      choice.dataset.date = date;
      choice.disabled = Boolean(minimum && date < minimum);
      choice.toggleAttribute("data-outside", date.slice(0, 7) !== month.slice(0, 7));
      choice.toggleAttribute("data-today", date === today);
      choice.setAttribute("aria-label", dateFormat.format(utc(date)));
      choice.setAttribute("aria-pressed", String(current === date));
      if (current === date || (!current && date === today)) focusDate = choice;
      grid.append(choice);
    }
    const footer = node("div", "", "rd-picker-footer");
    const jump = action("Сегодня", () => select(today), "rdw-button rd-link");
    jump.disabled = Boolean(minimum && today < minimum);
    footer.append(jump);
    popup.replaceChildren(header, grid, footer);
    place();
    if (Number.isInteger(focusIndex)) arrows.children[focusIndex].focus();
    else (focusDate || grid.querySelector("button:not(:disabled)") || arrows.lastElementChild).focus();
  }
  draw();
}

function timePicker(popup, current, endOfDay, select) {
  let hour = Number.isFinite(current) && current < 1440 ? Math.floor(current / 60) : 0;
  const minute = Number.isFinite(current) ? current % 60 : 0;

  function draw(focusMinute) {
    const hours = node("div", "", "rd-picker-grid rd-hours");
    for (let number = 0; number < 24; number++) {
      const choice = action(String(number).padStart(2, "0"), () => {
        hour = number;
        draw(true);
      });
      choice.setAttribute("aria-label", String(number).padStart(2, "0") + " ч");
      choice.setAttribute("aria-pressed", String(hour === number));
      hours.append(choice);
    }
    const minutes = node("div", "", "rd-picker-grid rd-minutes");
    const usefulMinutes = Array.from(new Set([0, 15, 30, 45, minute])).sort((a, b) => a - b);
    for (const number of usefulMinutes) {
      const choice = action(String(number).padStart(2, "0"), () => select(hour * 60 + number));
      choice.setAttribute("aria-label", String(number).padStart(2, "0") + " мин");
      choice.setAttribute("aria-pressed", String(number === minute));
      minutes.append(choice);
    }
    const footer = node("div", "", "rd-picker-footer");
    footer.append(node("span", "Точное время можно ввести в поле."));
    if (endOfDay) footer.append(action("24:00", () => select(1440), "rdw-button rd-link"));
    popup.replaceChildren(node("strong", timeText(hour * 60 + minute)), node("span", "Часы", "rd-time-label"), hours, node("span", "Минуты", "rd-time-label"), minutes, footer);
    place();
    const focusGrid = focusMinute ? minutes : hours;
    focusGrid.querySelector("[aria-pressed=true]").focus();
  }
  draw(false);
}

export function attachPicker(input, { type, initial, minimum, endOfDay = false }) {
  const isDate = type === "date";
  const label = input.labels[0]?.textContent || (isDate ? "Дата" : "Время");
  const field = node("div", "", "rd-picker-field");
  input.before(field);
  const trigger = action("", open, "rd-picker-toggle");
  trigger.setAttribute("aria-label", label + (isDate ? " · открыть календарь" : " · выбрать время"));
  trigger.setAttribute("aria-haspopup", "dialog");
  trigger.setAttribute("aria-expanded", "false");
  trigger.append(node("span", "", "rd-nav-mark " + (isDate ? "rd-nav-calendar" : "rd-nav-reminder")));
  field.append(input, trigger);
  input.autocomplete = "off";
  input.placeholder = isDate ? "дд.мм.гггг" : "чч:мм";

  function display(value) {
    input.value = isDate ? value.split("-").reverse().join(".") : timeText(value);
  }

  function validate() {
    const value = input.value.trim();
    const date = isDate ? readDate(value) : "";
    const valid = isDate ? date && (!minimum || date >= minimum) : Number.isFinite(readTime(value, endOfDay));
    input.setCustomValidity(!value || valid ? "" : isDate ? "Укажи подходящую дату в формате дд.мм.гггг." : "Укажи время в формате чч:мм.");
  }

  function open() {
    if (active?.trigger === trigger) {
      closePicker(true);
      return;
    }
    closePicker();
    const popup = node("div", "", "rd-picker");
    popup.setAttribute("role", "dialog");
    popup.setAttribute("aria-label", label);
    document.getElementById("repetdesk-week").append(popup);
    active = { trigger, popup, field };
    trigger.setAttribute("aria-expanded", "true");

    function select(value) {
      display(value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
      closePicker(true);
    }

    if (isDate) calendarPicker(popup, readDate(input.value), minimum, select);
    else timePicker(popup, readTime(input.value, endOfDay), endOfDay, select);
  }

  display(initial);
  validate();
  input.addEventListener("input", validate);
  input.addEventListener("keydown", (event) => {
    if (event.key === "ArrowDown" && event.altKey) {
      event.preventDefault();
      open();
    }
  });
}

if (typeof window !== "undefined") {
  document.addEventListener("pointerdown", (event) => {
    if (active && !active.popup.contains(event.target) && !active.field.contains(event.target)) closePicker();
  });
  document.addEventListener("scroll", (event) => {
    if (active && !active.popup.contains(event.target)) closePicker();
  }, true);
  window.addEventListener("resize", () => closePicker());
}
