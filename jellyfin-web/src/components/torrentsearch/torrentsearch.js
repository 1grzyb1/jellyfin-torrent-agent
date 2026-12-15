import confirm from '../confirm/confirm';
import toast from '../toast/toast';

import '../../elements/emby-button/emby-button';
import '../../elements/emby-button/paper-icon-button-light';

import './torrentsearch.scss';

// "Pobierz z Claude" on the home tab. The server (TorrentSearchController) only forwards to torrent-app
// on the server machine. Typing a title creates an agent job: Claude Code on the server works out
// whether it is a film or a series, finds the torrents and proposes a few here; after the user picks
// one it downloads it into "Filmy" / "Seriale" and adds English and Polish subtitles fitted to the file.

const POLL_MS = 3000;
const SHOWN_FINISHED = 4;
const ACTIVE_JOB = ['queued', 'searching', 'awaiting', 'starting', 'downloading', 'subtitles'];
const STEPS = ['Szukanie', 'Wybór', 'Pobieranie', 'Napisy'];
const LANG_NAMES = { eng: 'Angielskie', pol: 'Polskie' };
const STATUS_TEXT = {
    queued: 'W kolejce',
    searching: 'Claude szuka wydań…',
    awaiting: 'Wybierz wydanie do pobrania',
    starting: 'Claude uruchamia pobieranie…',
    downloading: 'Pobieranie',
    subtitles: 'Claude dobiera napisy…',
    done: 'Gotowe — jest w bibliotece',
    error: 'Nie udało się',
    cancelled: 'Anulowane',
    not_found: 'Nic nie znaleziono'
};
const STATUS_ICON = {
    queued: 'schedule',
    searching: 'travel_explore',
    awaiting: 'touch_app',
    starting: 'downloading',
    downloading: 'downloading',
    subtitles: 'subtitles',
    done: 'check_circle',
    error: 'error',
    cancelled: 'block',
    not_found: 'search_off'
};

function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = text;
    return node;
}

function icon(name, className) {
    const i = el('span', 'material-icons ' + name + (className ? ' ' + className : ''));
    i.setAttribute('aria-hidden', 'true');
    return i;
}

function button(label, className, onClick, iconName) {
    const b = el('button', 'emby-button ts-btn ' + (className || ''));
    b.type = 'button';
    b.setAttribute('is', 'emby-button');
    if (iconName) b.appendChild(icon(iconName));
    b.appendChild(el('span', '', label));
    b.addEventListener('click', onClick);
    return b;
}

function iconButton(iconName, title, onClick, key) {
    const b = el('button', 'paper-icon-button-light ts-iconbtn');
    b.type = 'button';
    b.setAttribute('is', 'paper-icon-button-light');
    b.title = title;
    b.setAttribute('aria-label', title);
    if (key) b.dataset.key = key;
    b.appendChild(icon(iconName));
    b.addEventListener('click', onClick);
    return b;
}

function chip(text, className, iconName) {
    const c = el('span', 'ts-chip ' + (className || ''));
    if (iconName) c.appendChild(icon(iconName));
    c.appendChild(el('span', '', text));
    return c;
}

function bytes(n) {
    if (!n) return '0 B';
    const units = ['B', 'kB', 'MB', 'GB', 'TB'];
    const i = Math.min(Math.floor(Math.log(n) / Math.log(1000)), units.length - 1);
    return (n / Math.pow(1000, i)).toFixed(i ? 1 : 0) + ' ' + units[i];
}

function duration(s) {
    if (!isFinite(s) || s <= 0) return '';
    if (s < 90) return Math.round(s) + ' s';
    if (s < 5400) return Math.round(s / 60) + ' min';
    const h = Math.floor(s / 3600);
    return h + ' h ' + Math.round((s - h * 3600) / 60) + ' min';
}

// ApiClient rejects with the fetch Response; the endpoints answer {error}
function errorText(response) {
    return Promise.resolve(response?.json ? response.json() : null)
        .catch(() => null)
        .then(body => body?.error || (response?.status ? 'HTTP ' + response.status : 'brak połączenia'));
}

// which step of STEPS the job is at (or failed at)
function stepOf(job) {
    switch (job.status) {
        case 'queued':
        case 'searching':
        case 'not_found': return 0;
        case 'awaiting': return 1;
        case 'starting':
        case 'downloading': return 2;
        case 'subtitles': return 3;
        case 'done': return STEPS.length;
        default:
            if (job.downloaded || job.summary || job.subtitles?.length) return 3;
            if (job.infoHash) return job.download?.status === 'done' ? 3 : 2;
            if (job.chosen) return 2;
            return job.candidates?.length ? 1 : 0;
    }
}

function progressBar(fraction, animated) {
    const bar = el('div', 'ts-progress' + (animated ? ' ts-progress--live' : ''));
    const fill = el('div', 'ts-progress-fill');
    fill.style.width = Math.max(0, Math.min(100, Math.round((fraction || 0) * 1000) / 10)) + '%';
    bar.appendChild(fill);
    return bar;
}

class TorrentSearch {
    constructor(elem, apiClient) {
        this.elem = elem;
        this.apiClient = apiClient;
        this.canDownload = false;
        this.openLogs = new Set();
        this.jobs = [];
        this.downloadList = [];
        this.online = undefined;
        this.lastRender = '';
        this.timer = null;
        this.render();
    }

    render() {
        const elem = this.elem;
        elem.classList.add('ts');
        elem.innerHTML = `
            <div class="ts-hero padded-left padded-right">
                <div class="ts-head">
                    <h2 class="sectionTitle ts-title">Pobierz z Claude</h2>
                    <span class="ts-status" hidden><span class="ts-status-dot"></span><span class="ts-status-text"></span></span>
                </div>
                <form class="ts-search" autocomplete="off">
                    <span class="material-icons auto_awesome ts-search-icon" aria-hidden="true"></span>
                    <input class="ts-search-input" type="search" maxlength="200" enterkeyhint="search"
                        placeholder="Film albo serial, np. Gorączka 1995" aria-label="Tytuł filmu albo serialu" />
                    <button is="emby-button" type="submit" class="emby-button ts-btn ts-btn--primary ts-search-go">
                        <span>Znajdź</span>
                    </button>
                </form>
                <div class="ts-hint">Claude sam rozpozna film albo serial i zaproponuje najlepsze wydania. Po Twoim wyborze pobierze je z polskimi i angielskimi napisami dopasowanymi do pliku.</div>
                <div class="ts-message" role="status"></div>
            </div>
            <div class="ts-jobs padded-left padded-right"></div>`;

        this.form = elem.querySelector('form');
        this.input = elem.querySelector('.ts-search-input');
        this.message = elem.querySelector('.ts-message');
        this.status = elem.querySelector('.ts-status');
        this.jobsElem = elem.querySelector('.ts-jobs');

        this.form.addEventListener('submit', e => {
            e.preventDefault();
            this.askAgent();
            return false;
        });
    }

    setMessage(text, isError) {
        this.message.textContent = text || '';
        this.message.classList.toggle('ts-message--error', !!isError);
    }

    setOnline(online) {
        if (online === this.online) return;
        this.online = online;
        this.status.hidden = online === null;
        this.status.classList.toggle('ts-status--off', online === false);
        this.status.querySelector('.ts-status-text').textContent = online ? 'Claude gotowy' : 'Claude offline';
        this.status.title = online ? 'Agent Claude na serwerze czeka na zadania.' :
            'Agent Claude na serwerze nie odpowiada (usługa torrent-agent). Nowe zadania poczekają w kolejce.';
    }

    // ---- actions ----

    askAgent() {
        const query = this.input.value.trim();
        if (!query) {
            this.input.focus();
            return;
        }
        if (!this.canDownload) {
            this.setMessage('Pobieranie jest dostępne tylko dla administratorów.', true);
            return;
        }
        const go = this.form.querySelector('.ts-search-go');
        go.disabled = true;
        this.setMessage('');
        this.apiClient.ajax({ type: 'POST', url: this.url('Agent/Jobs', { query }), dataType: 'json' })
            .then(() => {
                this.input.value = '';
                this.input.blur();
                return this.refresh();
            }, err => errorText(err).then(t => this.setMessage('Nie udało się wysłać: ' + t, true)))
            .finally(() => {
                go.disabled = false;
            });
    }

    jobAction(job, path, params, b) {
        if (b) b.disabled = true;
        return this.apiClient.ajax({ type: 'POST', url: this.url('Agent/Jobs/' + job.id + '/' + path, params), dataType: 'json' })
            .then(() => this.refresh(), err => {
                if (b) b.disabled = false;
                errorText(err).then(t => toast('Nie udało się: ' + t));
            });
    }

    cancelJob(job) {
        const text = job.status === 'downloading' ?
            'Przerwać pobieranie „' + (job.chosen?.film || job.query) + '” i usunąć pobrane części?' :
            'Anulować „' + job.query + '”?';
        confirm({ text, confirmText: 'Anuluj zadanie', cancelText: 'Wróć', primary: 'delete' })
            .then(() => this.jobAction(job, 'Cancel'), () => { /* closed */ });
    }

    cancelDownload(d) {
        confirm({ text: 'Przerwać pobieranie „' + d.name + '” i usunąć pobrane części?', confirmText: 'Przerwij', cancelText: 'Wróć', primary: 'delete' })
            .then(() => this.apiClient.ajax({ type: 'DELETE', url: this.url('Downloads/' + d.infoHash, { deleteFiles: true }) }))
            .then(() => this.refresh(), err => {
                if (err) errorText(err).then(t => toast('Nie udało się anulować: ' + t));
            });
    }

    toggleLog(job) {
        if (this.openLogs.has(job.id)) this.openLogs.delete(job.id);
        else this.openLogs.add(job.id);
        this.renderJobs(true);
    }

    // ---- job cards ----

    renderSteps(job) {
        const at = stepOf(job);
        const failed = ['error', 'cancelled', 'not_found'].includes(job.status);
        const list = el('ol', 'ts-steps');
        STEPS.forEach((name, i) => {
            let state = i < at ? 'done' : 'todo';
            if (i === at) state = failed ? 'failed' : 'active';
            const li = el('li', 'ts-step ts-step--' + state);
            const mark = el('span', 'ts-step-mark');
            if (state === 'done') mark.appendChild(icon('check'));
            else if (state === 'failed') mark.appendChild(icon('close'));
            else mark.textContent = String(i + 1);
            li.appendChild(mark);
            li.appendChild(el('span', 'ts-step-name', name));
            list.appendChild(li);
        });
        return list;
    }

    renderCandidate(job, c) {
        const recommended = c.id === job.recommended;
        const card = el('div', 'ts-cand' + (recommended ? ' ts-cand--rec' : ''));

        const tags = el('div', 'ts-cand-tags');
        if (recommended) tags.appendChild(chip('Polecany', 'ts-chip--accent', 'star'));
        tags.appendChild(chip(c.kind === 'series' ? 'Serial' : 'Film', '', c.kind === 'series' ? 'tv' : 'movie'));
        if (c.provider) tags.appendChild(el('span', 'ts-cand-provider', c.provider));
        card.appendChild(tags);

        card.appendChild(el('div', 'ts-cand-film', c.film || c.title));
        if (c.note) card.appendChild(el('div', 'ts-cand-note', c.note));
        const release = el('div', 'ts-cand-release', c.title);
        release.title = c.title;
        card.appendChild(release);

        const foot = el('div', 'ts-cand-foot');
        const stats = el('div', 'ts-cand-stats');
        if (c.size) stats.appendChild(chip(c.size, 'ts-chip--plain', 'save'));
        stats.appendChild(chip(String(c.seeds || 0), 'ts-chip--plain' + ((c.seeds || 0) < 5 ? ' ts-chip--warn' : ''), 'arrow_upward'));
        foot.appendChild(stats);
        if (this.canDownload) {
            const b = button('Pobierz', recommended ? 'ts-btn--primary' : 'ts-btn--ghost',
                e => this.jobAction(job, 'Confirm', { candidateId: c.id }, e.currentTarget), 'download');
            b.dataset.key = job.id + ':pick:' + c.id;
            foot.appendChild(b);
        }
        card.appendChild(foot);
        return card;
    }

    renderDownload(d, live) {
        const box = el('div', 'ts-dl');
        if (d.status === 'metadata') {
            box.appendChild(progressBar(0, true));
            box.appendChild(el('div', 'ts-dl-stats', 'Łączę się z peerami…'));
            return box;
        }
        box.appendChild(progressBar(d.progress, live && d.status !== 'done'));
        const stats = el('div', 'ts-dl-stats');
        stats.appendChild(el('strong', 'ts-dl-pct', Math.floor((d.progress || 0) * 100) + '%'));
        const parts = [];
        if (d.length) parts.push(bytes((d.progress || 0) * d.length) + ' z ' + bytes(d.length));
        if (d.status !== 'done') {
            parts.push(bytes(d.downloadSpeed) + '/s');
            parts.push(d.numPeers + (d.numPeers === 1 ? ' peer' : ' peerów'));
            const eta = d.downloadSpeed > 0 && d.length ? duration(d.length * (1 - d.progress) / d.downloadSpeed) : '';
            if (eta) parts.push('zostało ' + eta);
        }
        stats.appendChild(el('span', '', parts.join(' · ')));
        box.appendChild(stats);
        return box;
    }

    renderJob(job) {
        const active = ACTIVE_JOB.includes(job.status);
        const card = el('article', 'ts-card ts-card--' + job.status + (active ? '' : ' ts-card--finished'));

        // header: status icon, title, actions
        const head = el('header', 'ts-card-head');
        const badge = el('div', 'ts-card-icon' + (job.working || job.status === 'queued' ? ' ts-card-icon--busy' : ''));
        badge.appendChild(icon(STATUS_ICON[job.status] || 'help'));
        head.appendChild(badge);

        const titles = el('div', 'ts-card-titles');
        const title = el('div', 'ts-card-title');
        title.appendChild(el('span', '', job.chosen?.film || job.query));
        if (job.kind) title.appendChild(chip(job.kind === 'series' ? 'Serial' : 'Film', 'ts-chip--small'));
        titles.appendChild(title);
        let sub = STATUS_TEXT[job.status] || job.status;
        if (job.message && ['searching', 'subtitles', 'starting', 'queued'].includes(job.status)) sub = job.message;
        if (job.status === 'downloading' && job.downloadName) sub = job.downloadName;
        titles.appendChild(el('div', 'ts-card-sub', sub));
        if (job.chosen?.film && job.query !== job.chosen.film) {
            titles.appendChild(el('div', 'ts-card-query', 'Szukane: „' + job.query + '”'));
        }
        head.appendChild(titles);

        const actions = el('div', 'ts-card-actions');
        if (job.log?.length) {
            const open = this.openLogs.has(job.id);
            const b = iconButton('terminal', open ? 'Ukryj log Claude' : 'Pokaż log Claude', () => this.toggleLog(job), job.id + ':log');
            b.classList.toggle('ts-iconbtn--on', open);
            actions.appendChild(b);
        }
        if (this.canDownload) {
            if (active) actions.appendChild(iconButton('close', 'Anuluj', () => this.cancelJob(job), job.id + ':cancel'));
            else actions.appendChild(iconButton('delete_outline', 'Usuń z listy', e => this.jobAction(job, 'Dismiss', null, e.currentTarget), job.id + ':dismiss'));
        }
        head.appendChild(actions);
        card.appendChild(head);

        if (active || job.status === 'error') card.appendChild(this.renderSteps(job));

        // body
        const body = el('div', 'ts-card-body');
        if (job.status === 'awaiting') {
            if (job.comment) body.appendChild(this.note(job.comment, 'info'));
            const grid = el('div', 'ts-cands');
            for (const c of job.candidates || []) grid.appendChild(this.renderCandidate(job, c));
            body.appendChild(grid);
        } else if (job.status === 'downloading' && job.download) {
            body.appendChild(this.renderDownload(job.download, true));
        } else if (['subtitles', 'starting', 'searching', 'queued'].includes(job.status)) {
            body.appendChild(progressBar(0, true));
        } else if (job.status === 'done') {
            if (job.summary) body.appendChild(el('p', 'ts-summary', job.summary));
            if (job.subtitles?.length) {
                const subs = el('div', 'ts-subs');
                for (const s of job.subtitles) {
                    const c = chip('Napisy ' + (LANG_NAMES[s.lang] || s.lang).toLowerCase(), s.ok ? 'ts-chip--ok' : 'ts-chip--bad', s.ok ? 'check' : 'close');
                    if (s.text) c.title = s.text;
                    subs.appendChild(c);
                }
                body.appendChild(subs);
                for (const s of job.subtitles.filter(x => !x.ok && x.text)) {
                    body.appendChild(this.note((LANG_NAMES[s.lang] || s.lang) + ': ' + s.text, 'warn'));
                }
            }
        } else if (job.status === 'error') {
            body.appendChild(this.note(job.error || job.message || 'Nieznany błąd.', 'error'));
        } else if (job.status === 'not_found') {
            body.appendChild(this.note(job.error || job.message || 'Spróbuj innej pisowni albo dopisz rok.', 'warn'));
        }
        if (body.childElementCount) card.appendChild(body);

        if (this.openLogs.has(job.id) && job.log?.length) {
            const pre = el('pre', 'ts-log', job.log.map(l => l.text).join('\n'));
            pre.dataset.job = job.id;
            card.appendChild(pre);
        }
        return card;
    }

    note(text, kind) {
        const n = el('div', 'ts-note ts-note--' + kind);
        n.appendChild(icon({ info: 'info', warn: 'warning_amber', error: 'error_outline' }[kind] || 'info'));
        n.appendChild(el('span', '', text));
        return n;
    }

    renderOther(list) {
        const wrap = el('section', 'ts-other');
        wrap.appendChild(el('h3', 'ts-subhead', 'Inne pobierania'));
        for (const d of list) {
            const row = el('div', 'ts-card ts-card--compact');
            const head = el('header', 'ts-card-head');
            const badge = el('div', 'ts-card-icon');
            badge.appendChild(icon(d.kind === 'series' ? 'tv' : 'movie'));
            head.appendChild(badge);
            const titles = el('div', 'ts-card-titles');
            titles.appendChild(el('div', 'ts-card-title', d.name));
            if (d.status === 'error') titles.appendChild(el('div', 'ts-card-sub ts-card-sub--error', 'Błąd: ' + d.error));
            else titles.appendChild(this.renderDownload(d, true));
            head.appendChild(titles);
            if (this.canDownload) {
                const actions = el('div', 'ts-card-actions');
                actions.appendChild(iconButton('close', 'Przerwij pobieranie', () => this.cancelDownload(d), 'dl:' + d.infoHash));
                head.appendChild(actions);
            }
            row.appendChild(head);
            wrap.appendChild(row);
        }
        return wrap;
    }

    renderJobs(force) {
        const jobs = this.jobs;
        const linked = new Set(jobs.map(j => j.infoHash).filter(Boolean));
        const other = this.downloadList.filter(d => !linked.has(d.infoHash) && d.status !== 'done');
        const finished = jobs.filter(j => !ACTIVE_JOB.includes(j.status)).slice(0, SHOWN_FINISHED);
        const shown = jobs.filter(j => ACTIVE_JOB.includes(j.status)).concat(finished);

        // skip identical renders so focus, hover and text selection survive the polling
        const key = JSON.stringify([shown, other, [...this.openLogs], this.canDownload]);
        if (!force && key === this.lastRender) return;
        this.lastRender = key;

        const focused = this.elem.contains(document.activeElement) ? document.activeElement.dataset?.key : null;
        const logScroll = {};
        this.jobsElem.querySelectorAll('.ts-log').forEach(p => {
            logScroll[p.dataset.job] = p.scrollTop + p.clientHeight >= p.scrollHeight - 4 ? Infinity : p.scrollTop;
        });

        this.jobsElem.innerHTML = '';
        for (const job of shown) {
            const card = this.renderJob(job);
            // fade in only cards that were not on screen before
            if (this.seen && !this.seen.has(job.id)) card.classList.add('ts-card--new');
            this.jobsElem.appendChild(card);
        }
        this.seen = new Set(shown.map(j => j.id));
        if (other.length) this.jobsElem.appendChild(this.renderOther(other));

        this.jobsElem.querySelectorAll('.ts-log').forEach(p => {
            const s = logScroll[p.dataset.job];
            p.scrollTop = s === undefined || s === Infinity ? p.scrollHeight : s;
        });
        if (focused) this.jobsElem.querySelector('[data-key="' + CSS.escape(focused) + '"]')?.focus();
    }

    refresh() {
        return Promise.all([
            this.apiClient.getJSON(this.url('Agent/Jobs')),
            this.apiClient.getJSON(this.url('Downloads')).catch(() => this.downloadList),
            this.apiClient.getJSON(this.url('Agent/Status')).catch(() => null)
        ]).then(([jobs, downloads, status]) => {
            if (!this.elem) return;
            this.jobs = jobs;
            this.downloadList = downloads || [];
            this.setOnline(status ? !!status.online : null);
            this.renderJobs();
        }).catch(err => console.warn('[TorrentSearch] refresh', err?.status || err));
    }

    url(path, params) {
        return this.apiClient.getUrl('TorrentSearch/' + path, params);
    }

    resume() {
        // A stock server (or a user without access) answers 404/401 - the section stays hidden then.
        this.apiClient.getJSON(this.url('Capabilities')).then(c => {
            if (!this.elem) return;
            this.canDownload = c.canDownload;
            this.elem.classList.remove('hide');
            this.input.disabled = !c.canDownload;
            if (!c.canDownload) this.setMessage('Pobieranie jest dostępne tylko dla administratorów.');
            this.refresh();
            clearInterval(this.timer);
            this.timer = setInterval(() => this.refresh(), POLL_MS);
        }, () => this.elem?.classList.add('hide'));
    }

    pause() {
        clearInterval(this.timer);
        this.timer = null;
    }

    destroy() {
        this.pause();
        this.elem = null;
        this.apiClient = null;
    }
}

export default TorrentSearch;
