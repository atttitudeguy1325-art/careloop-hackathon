export function isReminderTime(value) {
  return typeof value === "string" && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value);
}

export function getExplicitClockTimes(value) {
  const tokens = String(value || "").match(
    /\b(?:(?:0?[1-9]|1[0-2])(?::[0-5]\d)?\s*[ap]\.?m\.?|(?:[01]\d|2[0-3]):[0-5]\d)\b/gi
  ) || [];

  return [...new Set(tokens.map((token) => {
    const match = token.trim().match(/^(\d{1,2})(?::([0-5]\d))?\s*([ap])?\.?m\.?$/i);
    if (match && match[3]) {
      let hour = Number(match[1]) % 12;
      if (match[3].toLowerCase() === "p") hour += 12;
      return `${String(hour).padStart(2, "0")}:${match[2] || "00"}`;
    }

    const [hour, minute] = token.split(":");
    return `${hour.padStart(2, "0")}:${minute}`;
  }))];
}

export function getLocalDateTime(date, timeZone) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23"
  }).formatToParts(date);
  const values = Object.fromEntries(parts.map(({ type, value }) => [type, value]));
  return {
    date: `${values.year}-${values.month}-${values.day}`,
    time: `${values.hour}:${values.minute}`
  };
}

export function getDueReminderOccurrences(now, timeZone, reminderTimes, lookbackMinutes = 2) {
  const times = new Set(reminderTimes.filter(isReminderTime));
  const due = new Map();
  for (let offset = 0; offset <= lookbackMinutes; offset += 1) {
    const local = getLocalDateTime(new Date(now.getTime() - offset * 60_000), timeZone);
    if (times.has(local.time)) {
      due.set(`${local.date}|${local.time}`, local);
    }
  }
  return [...due.values()];
}

export function getDoseOccurrenceProgress(medication, now, timeZone) {
  const resolvedTimeZone = timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  const local = getLocalDateTime(now, resolvedTimeZone);
  const times = medication?.reminderTimesConfirmed !== false && Array.isArray(medication?.reminderTimes)
    ? [...new Set(medication.reminderTimes.filter(isReminderTime))].sort()
    : [];
  const takenTimes = new Set(
    (Array.isArray(medication?.takenReminderKeys) ? medication.takenReminderKeys : [])
      .filter((key) => typeof key === "string")
      .map((key) => key.split("|"))
      .filter(([medicationId, localDate, time, keyTimeZone]) =>
        medicationId === medication.id &&
        localDate === local.date &&
        keyTimeZone === resolvedTimeZone &&
        times.includes(time)
      )
      .map(([, , time]) => time)
  );
  const dueTimes = times.filter((time) => time <= local.time && !takenTimes.has(time));
  const upcomingTimes = times.filter((time) => time > local.time && !takenTimes.has(time));

  return {
    date: local.date,
    time: local.time,
    timeZone: resolvedTimeZone,
    times,
    takenTimes,
    dueTimes,
    upcomingTimes,
    complete: times.length > 0 && takenTimes.size >= times.length
  };
}
