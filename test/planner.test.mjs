import test from "node:test";
import assert from "node:assert/strict";
import { changePlan, checkPlan, emptyPlan, financialSummary, freeSlots, occurrences, unpaidEvents, weeklyReminder } from "../planner.mjs";
import { readDate, readTime } from "../pickers.mjs";

const now = new Date(2026, 11, 9, 12);
const makeLesson = () => changePlan(emptyPlan(), {
  type: "create",
  event: { title: "Занятие", category: "lesson", date: "2026-12-12", from: 600, to: 660, weekly: true }
}, () => "lesson");

test("перенос через границу недели сохраняет серию и показывает занятие ровно один раз", () => {
  const plan = changePlan(makeLesson(), {
    type: "move", id: "lesson", origin: "2026-12-12",
    slot: { date: "2026-12-14", from: 900, to: 960 }
  }, undefined, now);
  assert.deepEqual(occurrences(plan, "2026-12-07", "2026-12-13"), []);
  const following = occurrences(plan, "2026-12-14", "2026-12-20");
  assert.deepEqual(following.map((event) => [event.date, event.from, event.origin]), [
    ["2026-12-14", 900, "2026-12-12"], ["2026-12-19", 600, "2026-12-19"]
  ]);
});

test("окна учитывают рабочие события и проверяются повторно при переносе", () => {
  const plan = changePlan(makeLesson(), {
    type: "create",
    event: { title: "Работа", category: "work", date: "2026-12-11", from: 480, to: 990 }
  }, () => "job");
  const lesson = occurrences(plan, "2026-12-12")[0];
  const slots = freeSlots(plan, lesson, "2026-12-11", 540, 1260, now);
  assert.equal(slots[0].from, 990);
  assert.throws(() => changePlan(plan, {
    type: "move", id: "lesson", origin: "2026-12-12",
    slot: { date: "2026-12-11", from: 960, to: 1020 }
  }, undefined, now), /недоступно/);
});

test("оплата относится к конкретному занятию, а неоплаты появляются после окончания", () => {
  const plan = changePlan(makeLesson(), { type: "payment", id: "lesson", origin: "2026-12-12", paid: true });
  assert.equal(unpaidEvents(plan, new Date(2026, 11, 19, 10, 59)).length, 0);
  assert.deepEqual(unpaidEvents(plan, new Date(2026, 11, 19, 11)).map((item) => item.date), ["2026-12-19"]);
});

test("напоминание повторяется по воскресеньям в 20:00 по Москве", () => {
  const reminder = weeklyReminder(new Date("2026-12-13T17:01:00Z"));
  assert.match(reminder, /DTSTART:20261220T170000Z\r\n/);
  assert.match(reminder, /RRULE:FREQ=WEEKLY;BYDAY=SU\r\n/);
  assert.match(reminder, /BEGIN:VALARM\r\nTRIGGER:PT0M\r\nACTION:DISPLAY/);
  assert.ok(reminder.split("\r\n").every((line) => Buffer.byteLength(line) <= 75));
});

test("расписание 0.1.0 читается, а занятия можно связать с карточкой ученика", () => {
  const { students, ...previous } = makeLesson();
  assert.deepEqual(checkPlan(previous).students, []);
  const plan = changePlan(previous, { type: "saveStudent", name: "Ученик", notes: "Цель" }, () => "student");
  const linked = changePlan(plan, {
    type: "create",
    event: { title: "Занятие", category: "lesson", studentId: "student", date: "2026-12-11", from: 600, to: 660 }
  }, () => "new-lesson");
  assert.equal(occurrences(linked, "2026-12-11")[0].studentId, "student");
  assert.equal(occurrences(linked, "2026-12-12")[0].title, "Занятие");
});

test("поле даты проверяет календарь, поле времени сохраняет точные минуты и 24:00 для окончания", () => {
  assert.equal(readDate("1.2.2028"), "2028-02-01");
  assert.equal(readDate("29.02.2028"), "2028-02-29");
  assert.equal(readDate("29.02.2027"), "");
  assert.equal(readTime("9:37"), 577);
  assert.ok(Number.isNaN(readTime("24:00")));
  assert.equal(readTime("24:00", true), 1440);
});

const groupLesson = { title: "Практика", category: "lesson", groupId: "group", date: "2026-11-30", from: 600, to: 690, weekly: true };
function withGroup() {
  let plan = emptyPlan();
  for (const [id, rate] of [["ann", 100000], ["max", 80000]]) {
    plan = changePlan(plan, { type: "saveStudent", name: id, hourlyRate: rate }, () => id);
  }
  plan = changePlan(plan, { type: "saveGroup", name: "ОГЭ", studentIds: ["ann", "max"] }, () => "group");
  return changePlan(plan, { type: "create", event: groupLesson }, () => "lesson");
}

test("состав и ставки закреплены за занятием, один перевод покрывает только своего участника", () => {
  let plan = withGroup();
  plan = changePlan(plan, { type: "saveStudent", id: "ann", name: "Анна", hourlyRate: 120000 });
  plan = changePlan(plan, { type: "saveGroup", id: "group", name: "ОГЭ", studentIds: ["ann"] });
  const ref = { id: "lesson", origin: groupLesson.date };
  plan = changePlan(plan, { ...ref, type: "saveTransfer", transfer: { studentId: "ann", date: "2026-12-01", amount: 150000 } }, () => "a", now);
  plan = changePlan(plan, { ...ref, type: "saveTransfer", transfer: { studentId: "max", date: "2026-12-02", amount: 50000 } }, () => "b", now);
  const event = occurrences(plan, groupLesson.date)[0];
  assert.deepEqual(event.accounts.map((a) => [a.expected, a.received, a.paid]), [[150000, 150000, true], [120000, 50000, false]]);
  assert.equal(event.paid, false);
  assert.throws(() => changePlan(plan, { type: "edit", ...ref, event: groupLesson }), /оплата/);
  assert.deepEqual(financialSummary(plan, "2026-11-01", "2026-11-30"), { expected: 270000, received: 0, unrated: 0, legacy: 0 });
  assert.equal(financialSummary(plan, "2026-12-01", "2026-12-31").received, 200000);
  plan = changePlan(plan, { ...ref, type: "saveTransfer", transfer: { id: "b", studentId: "max", date: "2026-12-02", amount: 120000 } }, undefined, now);
  assert.equal(occurrences(plan, groupLesson.date)[0].paid, true);
  assert.equal(occurrences(plan, "2026-12-07")[0].paid, false);
  plan = changePlan(plan, { ...ref, type: "removeTransfer", transferId: "a" });
  assert.deepEqual(occurrences(plan, groupLesson.date)[0].accounts.map((a) => a.paid), [false, true]);
});

test("разовый урок с переводом становится серией в день переноса, последующие правки касаются одного повтора", () => {
  const event = { title: "Урок", category: "lesson", date: "2026-11-28", from: 600, to: 660, hourlyRate: 123450 };
  let plan = changePlan(emptyPlan(), { type: "create", event }, () => "item");
  const ref = { id: "item", origin: event.date };
  plan = changePlan(plan, { ...ref, type: "edit", event: { ...event, date: "2026-12-01" } });
  plan = changePlan(plan, { ...ref, type: "saveTransfer", transfer: { amount: 123450, date: "2026-11-29" } }, () => "transfer", now);
  plan = changePlan(plan, { ...ref, type: "edit", event: { ...event, date: "2026-12-01", weekly: true } });
  assert.deepEqual(occurrences(plan, event.date, "2026-12-14").map((e) => [e.date, e.paid]), [["2026-12-01", true], ["2026-12-08", false]]);
  assert.equal(financialSummary(plan, "2026-11-23", "2026-11-29").received, 123450);
  assert.equal(financialSummary(plan, "2026-11-30", "2026-12-06").received, 0);
  plan = changePlan(plan, { id: "item", origin: "2026-12-08", type: "edit", event: { ...event, date: "2026-12-09" } });
  assert.deepEqual(occurrences(plan, "2026-12-07", "2026-12-16").map((e) => e.date), ["2026-12-09", "2026-12-15"]);
});

test("старые отметки сохраняются без выдуманной ставки и даты получения", () => {
  const event = { id: "old", title: "Занятие", date: "2026-12-01", from: 600, to: 660, category: "lesson", studentId: "s" };
  let plan = checkPlan({ version: 1, events: [event], paid: { "old/2026-12-01": true }, exceptions: {}, students: [{ id: "s", name: "Ученик" }] });
  assert.deepEqual(financialSummary(plan, event.date, event.date), { expected: 0, received: 0, unrated: 1, legacy: 1 });
  plan = changePlan(plan, { type: "saveStudent", id: "s", name: "Ученик", hourlyRate: 100000 });
  assert.deepEqual(financialSummary(plan, event.date, event.date), { expected: 100000, received: 0, unrated: 0, legacy: 1 });
  assert.equal(occurrences(plan, event.date)[0].paid, true);
});

test("старые серии, перенос и замена ученика получают ставку из нужной карточки", () => {
  const lesson = { id: "series", title: "Занятие", date: "2026-12-05", from: 600, to: 720,
    category: "lesson", studentId: "a", weekly: true };
  const saved = { ...emptyPlan(), events: [lesson],
    students: [{ id: "a", hourlyRate: 40000 }, { id: "b", hourlyRate: 60000 }],
    exceptions: {
      "series/2026-12-05": { ...lesson, date: "2026-12-07", studentId: "b" },
      "series/2026-12-12": { date: "2026-12-11" },
      "series/2026-12-19": { ...lesson, date: "2026-12-19", hourlyRate: 0 }
    }, paid: { "series/2026-12-12": [{ id: "p", date: "2026-12-10", amount: 80000 }] } };
  const plan = checkPlan(saved);
  assert.deepEqual(financialSummary(plan, "2026-12-07", "2026-12-13"), { expected: 200000, received: 80000, unrated: 0, legacy: 0 });
  assert.equal(occurrences(plan, "2026-12-19")[0].hourlyRate, 0);
  assert.deepEqual(checkPlan(plan), plan);
  assert.equal(saved.events[0].hourlyRate, undefined);
});

test("добавленная ставка заполняет пустую цену участника группы и сохраняет заданную вручную", () => {
  const plan = withGroup();
  plan.events[0].members[0].hourlyRate = null;
  plan.events[0].members[1].hourlyRate = 50000;
  delete plan.students[0].hourlyRate;
  const updated = changePlan(plan, { type: "saveStudent", id: "ann", name: "Анна", hourlyRate: 60000 });
  const later = changePlan(updated, { type: "saveStudent", id: "ann", name: "Анна", hourlyRate: 70000 });
  assert.deepEqual(occurrences(later, groupLesson.date)[0].accounts.map((a) => a.expected), [90000, 75000]);
});

test("обычное рабочее событие тоже можно повторять еженедельно и завершить", () => {
  const event = { title: "Смена", category: "work", date: "2026-12-03", from: 540, to: 660 };
  let plan = changePlan(emptyPlan(), { type: "create", event }, () => "job");
  plan = changePlan(plan, { type: "edit", id: "job", origin: event.date, event: { ...event, weekly: true } });
  plan = changePlan(plan, { type: "stop", id: "job", origin: "2026-12-10" });
  assert.deepEqual(occurrences(plan, event.date, "2026-12-31").map((e) => e.date), [event.date, "2026-12-10"]);
});
