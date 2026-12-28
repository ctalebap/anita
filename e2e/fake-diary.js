// A stand-in for the NIT diary page, shaped like the real one where Anita's content
// script relies on it: <nit-week-range> with .left / .date ("14.12-20.12") / .right,
// day blocks labelled "Понеділок, 07.12", lessons labelled "3-й урок" + subject.
export function fakeDiaryHtml({ lessons, siteToken, siteExp }) {
  return `<!doctype html><meta charset="utf-8"><title>НІТ</title>
<script>localStorage.setItem('access_token', ${JSON.stringify(siteToken)});
localStorage.setItem('refresh_token', 'site-refresh-must-not-be-used');
localStorage.setItem('expires_at', '${siteExp * 1000}');</script>
<style>.day{display:flex;margin:12px;border:1px solid #ccc}.label{writing-mode:vertical-rl;padding:6px}
.lesson{display:flex;gap:12px;padding:20px;border-bottom:1px solid #eee}.left,.right{cursor:pointer;padding:4px 10px}</style>
<nit-week-range><div class="left">&lt;</div><div class="date"></div><div class="right">&gt;</div></nit-week-range>
<div id="days"></div>
<script>
const LESSONS = ${JSON.stringify(lessons)};
const NAMES = ['Неділя','Понеділок','Вівторок','Середа','Четвер',"П'ятниця",'Субота'];
const pad = (n) => String(n).padStart(2, '0');
const iso = (d) => d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
const now = new Date();
let monday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - ((now.getDay() + 6) % 7));
function render() {
  const sun = new Date(monday); sun.setDate(sun.getDate() + 6);
  document.querySelector('.date').textContent = pad(monday.getDate()) + '.' + pad(monday.getMonth() + 1) + '-' + pad(sun.getDate()) + '.' + pad(sun.getMonth() + 1);
  const days = document.getElementById('days');
  days.replaceChildren();
  // Re-render a little later, like the real app waiting for its API call.
  setTimeout(() => {
    for (let i = 0; i < 6; i++) {
      const d = new Date(monday); d.setDate(d.getDate() + i);
      const box = document.createElement('div'); box.className = 'day';
      const label = document.createElement('div'); label.className = 'label';
      label.innerHTML = '<span>' + NAMES[d.getDay()] + ', ' + pad(d.getDate()) + '.' + pad(d.getMonth() + 1) + '</span>';
      const list = document.createElement('div');
      for (let n = 1; n <= 6; n++) {
        const l = LESSONS.find((x) => x.date === iso(d) && x.number === n);
        const row = document.createElement('div'); row.className = 'lesson';
        row.innerHTML = '<div class="num">' + n + '-й урок</div><div class="subj"><b>' + (l ? l.subject : 'Урок') + '</b><div>' + (l && l.homework ? 'Д.з.: ' + l.homework : '') + '</div></div>';
        list.append(row);
      }
      box.append(label, list); days.append(box);
    }
  }, 150);
}
document.querySelector('.left').onclick = () => { monday.setDate(monday.getDate() - 7); render(); };
document.querySelector('.right').onclick = () => { monday.setDate(monday.getDate() + 7); render(); };
render();
</script>`;
}
