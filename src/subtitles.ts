// External subtitle files (.srt / .vtt / .ass / .ssa) parsed in JavaScript and drawn over the video.
import { File } from 'expo-file-system';

export type Cue = { start: number; end: number; text: string };

function ts(t: string): number {
  // 00:01:02,345  |  01:02.345  |  0:01:02.34 (ASS)
  const m = t.trim().replace(',', '.').split(':');
  let sec = 0;
  for (const part of m) sec = sec * 60 + parseFloat(part || '0');
  return sec;
}

function clean(text: string) {
  return text
    .replace(/\{\\[^}]*\}/g, '') // ASS override tags {\i1}
    .replace(/\\N/gi, '\n')
    .replace(/<[^>]+>/g, '') // <i>, <font …>
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .trim();
}

export function parseSubtitles(raw: string, ext: string): Cue[] {
  const text = raw.replace(/^﻿/, '').replace(/\r/g, '');
  const cues: Cue[] = [];
  if (ext === 'ass' || ext === 'ssa') {
    let fmt: string[] = [];
    for (const line of text.split('\n')) {
      if (line.startsWith('Format:') && !fmt.length) fmt = line.slice(7).split(',').map((s) => s.trim().toLowerCase());
      if (!line.startsWith('Dialogue:')) continue;
      const f = fmt.length ? fmt : ['layer', 'start', 'end', 'style', 'name', 'marginl', 'marginr', 'marginv', 'effect', 'text'];
      const parts = line.slice(9).split(',');
      const ti = f.indexOf('text');
      const body = parts.slice(ti).join(',');
      const t = clean(body);
      if (t) cues.push({ start: ts(parts[f.indexOf('start')]), end: ts(parts[f.indexOf('end')]), text: t });
    }
  } else {
    // SRT and WebVTT share the "start --> end" block layout
    for (const block of text.split(/\n{2,}/)) {
      const lines = block.split('\n');
      const ti = lines.findIndex((l) => l.includes('-->'));
      if (ti < 0) continue;
      const [a, b] = lines[ti].split('-->');
      const t = clean(lines.slice(ti + 1).join('\n'));
      if (t) cues.push({ start: ts(a), end: ts(b.trim().split(/\s+/)[0]), text: t });
    }
  }
  cues.sort((x, y) => x.start - y.start);
  return cues;
}

export async function loadSubtitles(uri: string): Promise<Cue[]> {
  let name = uri;
  try {
    name = decodeURIComponent(uri);
  } catch {}
  const ext = (name.match(/\.([a-z0-9]+)$/i)?.[1] ?? name.split('?')[0].split('.').pop() ?? 'srt').toLowerCase();
  const raw = /^https?:/i.test(uri) ? await (await fetch(uri)).text() : await new File(uri).text();
  return parseSubtitles(raw, ext);
}

/** Text to show at time t (binary search; cues are sorted by start). */
export function cueAt(cues: Cue[], t: number): string {
  let lo = 0,
    hi = cues.length - 1,
    found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (cues[mid].start <= t) {
      found = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  const out: string[] = [];
  // overlapping cues: walk back a few
  for (let i = found; i >= 0 && i > found - 4; i--) if (cues[i].end > t) out.unshift(cues[i].text);
  return out.join('\n');
}
