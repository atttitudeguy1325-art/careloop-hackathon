import test from "node:test";
import assert from "node:assert/strict";
import {
  getDueReminderOccurrences,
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
