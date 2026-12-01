-- Loads curriculum.json (from scripts/fetch-curriculum.js) into strands/expectations.
-- Only needed to rebuild the curriculum, e.g. after a new curriculum document is released.
-- Run in the Supabase SQL editor, pasting the JSON between the $json$ markers.
-- It replaces the existing curriculum, which also removes tags on saved work,
-- so do this between school years.

do $$
declare
  payload jsonb := $json$ PASTE_CURRICULUM_JSON_HERE $json$::jsonb;
  k text; course jsonb; subj text; gr smallint; s jsonb; o jsonb; sp jsonb;
  sid int; oid int; osort int; ssort int;
begin
  delete from public.strands where grade in (2,3);
  for k, course in select * from jsonb_each(payload) loop
    subj := split_part(k, '_', 1);
    gr := split_part(k, '_', 2)::smallint;
    for s in select * from jsonb_array_elements(course->'strands') loop
      insert into public.strands (subject_id, grade, letter, title, hidden_by_default)
      values (subj, gr, s->>'letter', s->>'title', (subj in ('math','hpe') and s->>'letter' = 'A'))
      returning id into sid;
      osort := 0;
      for o in select * from jsonb_array_elements(s->'overall') loop
        osort := osort + 1;
        insert into public.expectations (strand_id, parent_id, grade, level, code, title, body, sort)
        values (sid, null, gr, 'overall', o->>'code', nullif(o->>'title',''), o->>'text', osort * 100)
        returning id into oid;
        ssort := 0;
        for sp in select * from jsonb_array_elements(o->'specific') loop
          ssort := ssort + 1;
          insert into public.expectations (strand_id, parent_id, grade, level, code, title, body, sort)
          values (sid, oid, gr, 'specific', sp->>'code', nullif(sp->>'title',''), sp->>'text', osort * 100 + ssort);
        end loop;
      end loop;
    end loop;
  end loop;
end $$;
