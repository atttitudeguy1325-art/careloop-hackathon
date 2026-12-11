import test from "node:test";
import assert from "node:assert/strict";
import {
  getDueReminderOccurrences,
  getDoseOccurrenceProgress,
  getExplicitClockTimes,
  isReminderTime
} from "../shared/medication-reminders.js";

test("normalizes explicit 12-hour and 24-hour times without inventing a time", () => {
  assert.deepEqual(
    getExplicitClockTimes("Take at 8:05 AM and again at 20:30; no time tomorrow."),
    ["08:05", "20:30"]
  );
  assert.equal(isReminderTime("23:59"), true);
  assert.equal(isReminderTime("24:00"), false);
  assert.deepEqual(getExplicitClockTimes("Take in the morning."), []);
});

test("finds due times using the subscribed device timezone across midnight", () => {
  const now = new Date("2026-01-01T18:31:30.000Z");
  assert.deepEqual(
    getDueReminderOccurrences(now, "Asia/Kolkata", ["23:59", "00:00", "08:00"]),
    [
      { date: "2026-01-02", time: "00:00" },
      { date: "2026-01-01", time: "23:59" }
    ]
  );
});

test("tracks taken doses by local date, time, and timezone instead of medication-wide status", () => {
  const medication = {
    id: "med-1",
    status: "TAKEN",
    reminderTimes: ["06:00", "07:00"],
    takenReminderKeys: [
      "med-1|2026-02-01|06:00|Asia/Kolkata",
      "med-1|2026-02-01|07:00|UTC"
    ]
  };
  const afterFirstDose = getDoseOccurrenceProgress(
    medication,
    new Date("2026-02-01T01:00:00.000Z"),
    "Asia/Kolkata"
  );
  assert.equal(afterFirstDose.time, "06:30");
  assert.equal(afterFirstDose.takenTimes.size, 1);
  assert.deepEqual(afterFirstDose.upcomingTimes, ["07:00"]);
  assert.equal(afterFirstDose.complete, false);

  const secondDoseDue = getDoseOccurrenceProgress(
    medication,
    new Date("2026-02-01T02:00:00.000Z"),
    "Asia/Kolkata"
  );
  assert.deepEqual(secondDoseDue.dueTimes, ["07:00"]);
  assert.equal(secondDoseDue.complete, false);

  medication.takenReminderKeys.push("med-1|2026-02-01|07:00|Asia/Kolkata");
  assert.equal(
    getDoseOccurrenceProgress(medication, new Date("2026-02-01T02:00:00.000Z"), "Asia/Kolkata").complete,
    true
  );
});

test("does not count or schedule an unconfirmed reminder time", () => {
  const progress = getDoseOccurrenceProgress(
    {
      id: "med-2",
      reminderTimes: ["07:00"],
      reminderTimesConfirmed: false
    },
    new Date("2026-02-01T02:00:00.000Z"),
    "Asia/Kolkata"
  );
  assert.deepEqual(progress.times, []);
  assert.deepEqual(progress.dueTimes, []);
  assert.equal(progress.complete, false);
});
