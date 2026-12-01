// Fetches Grade 2 and Grade 3 expectations from Ontario's Curriculum and Resources
// site (dcp.edu.gov.on.ca) and downloads them as curriculum.json.
//
// How to run: open https://www.dcp.edu.gov.on.ca/en/ in a desktop browser, open the
// developer console, paste this whole file, and press Enter.
//
// Output shape: { "<subject>_<grade>": { course, name, strands: [ { letter, title,
//   overall: [ { code, title, text, specific: [ { code, title, text } ] } ] } ] } }
// The keys match the subject ids in the `subjects` table (language, math, science,
// social, hpe, arts). Load it with supabase/load-curriculum.sql.

(async () => {
  const API = 'https://ws.api.dcp.edu.gov.on.ca/content/api/items';
  const COURSES = {
    math: ['ele___math___grade_2', 'ele___math___grade_3'],
    language: ['lang___fra___grade_2', 'lang___fra___grade_3'], // English Language (2023), despite the codename
    science: ['sci___tech___grade_2', 'sci___tech___grade_3'],
    social: ['sshg___grade_1__copy_', 'sshg___grade_2__copy_'], // Grade 2 and Grade 3 Social Studies (2023)
    hpe: ['hpe___grade_2', 'hpe___grade_3'],
    arts: ['arts___grade_2', 'arts___grade_3'],
  };

  const cache = {};
  const get = (it, k) => it?.elements?.[k]?.value ?? '';
  const strip = (html) => {
    const d = document.createElement('div');
    d.innerHTML = html || '';
    return d.textContent.replace(/\s+/g, ' ').trim();
  };
  async function getMany(names) {
    const need = [...new Set(names)].filter((n) => !cache[n]);
    for (let i = 0; i < need.length; i += 50) {
      const chunk = need.slice(i, i + 50);
      const r = await fetch(`${API}?language=en-CA&system.codename[in]=${chunk.join(',')}&depth=0&elements=`).then((x) => x.json());
      for (const it of r.items) cache[it.system.codename] = it;
    }
  }

  async function extract(course) {
    await getMany([course]);
    let frontier = [course];
    const strands = [];
    const seen = new Set();
    for (let depth = 0; depth < 5 && frontier.length; depth++) {
      const next = [];
      for (const n of frontier) {
        if (seen.has(n)) continue;
        seen.add(n);
        const it = cache[n];
        if (!it) continue;
        if (it.system.type === 'l3___strand') { strands.push(n); continue; }
        for (const [k, v] of Object.entries(it.elements)) {
          if (Array.isArray(v.value) && typeof v.value[0] === 'string' && !['resources', 'revision_history', 'part_of', 'prerequisites'].includes(k)) next.push(...v.value);
        }
      }
      await getMany(next.filter((x) => !seen.has(x)));
      frontier = next;
    }
    const out = [];
    for (const s of strands) {
      const st = cache[s];
      const overallIds = get(st, 'overall_expectations') || [];
      await getMany(overallIds);
      const strand = { letter: String(get(st, 'title_index')).trim(), title: String(get(st, 'title')).trim(), overall: [] };
      for (const o of overallIds) {
        const oe = cache[o];
        if (!oe) continue;
        const specIds = get(oe, 'specific_expectations') || [];
        await getMany(specIds);
        strand.overall.push({
          code: String(get(oe, 'title_index')).trim(),
          title: String(get(oe, 'title')).trim(),
          text: strip(get(oe, 'content')),
          specific: specIds.map((x) => cache[x])
            .filter((e) => e && e.system.type === 'l5___specific_expectation')
            .map((e) => ({ code: String(get(e, 'title_index')).trim(), title: String(get(e, 'title')).trim(), text: strip(get(e, 'content')) })),
        });
      }
      out.push(strand);
    }
    return { course, name: get(cache[course], 'name'), strands: out };
  }

  const all = {};
  for (const [subject, list] of Object.entries(COURSES)) {
    for (const [i, c] of list.entries()) all[`${subject}_${i + 2}`] = await extract(c);
  }
  const blob = new Blob([JSON.stringify(all, null, 1)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'curriculum.json';
  a.click();
  console.log('Done', Object.fromEntries(Object.entries(all).map(([k, v]) => [k, v.strands.length + ' strands'])));
})();
