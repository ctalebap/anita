// Synthetic NIT API data in the shape the real API returns (no real personal data).

let counter = 0;

/** ObjectId whose first 4 bytes encode `iso` time. */
export function oid(iso, n = ++counter) {
  const sec = Math.floor(Date.parse(iso) / 1000).toString(16).padStart(8, '0');
  return sec + String(n).padStart(16, '0');
}

export function mark(point, extra = {}) {
  return {
    absense: null, customMark: null, day: null,
    id: extra.id || oid('2026-12-08T10:00:00Z'),
    isVerbalFormed: null, journalDayColumnName: null, journalDayId: 'jd', journalDayShortColumnName: null,
    journalId: 'j', letterMark: null, leveledMark: null, notes: null, point,
    ...extra,
  };
}

export function lesson(subject, { hw = null, hwId = null, hwAt = null, marks = [], number = 1, urls = [] } = {}) {
  return {
    number, index: number, name: `${number}-й урок`, subject, isFds: false,
    homework: hw, homeworkId: hw ? (hwId || oid('2026-12-01T00:00:00Z')) : null, homeworkUpdatedAt: hwAt,
    homeworkImplementationId: null, lessonContent: '', marks, homeworkAttachments: [],
    isChecked: false, isRequiredToSubmit: false, urls,
  };
}

/** {'2026-12-07': [lesson, …], …} → API week response. */
export function week(lessonsByDay) {
  const data = Object.entries(lessonsByDay).map(([day, subjects]) => ({
    isDayOff: false, dayOffType: 0, dayOffFrom: null, dayOffTo: null,
    subjects: subjects.map((s, i) => ({ ...s, number: s.number === 1 ? i + 1 : s.number, index: i + 1 })),
    date: `${day}T00:00:00Z`, dayOfWeek: new Date(`${day}T00:00:00Z`).getUTCDay() || 7,
  }));
  for (const d of data) for (const s of d.subjects) for (const m of s.marks) if (!m.day) m.day = d.date;
  return { data, total: data.length };
}
