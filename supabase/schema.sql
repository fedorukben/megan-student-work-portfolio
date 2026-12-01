-- Student Work Portfolio — database schema (already applied to the Supabase project).
-- Kept here for reference and for rebuilding the project from scratch.

-- Curriculum (read-only reference data)
create table public.subjects (
  id text primary key,
  name text not null,
  curriculum_year text,
  sort smallint not null default 0
);

create table public.strands (
  id serial primary key,
  subject_id text not null references public.subjects(id) on delete cascade,
  grade smallint not null check (grade in (2,3)),
  letter text not null,
  title text not null,
  hidden_by_default boolean not null default false,
  unique (subject_id, grade, letter)
);

create table public.expectations (
  id serial primary key,
  strand_id int not null references public.strands(id) on delete cascade,
  parent_id int references public.expectations(id) on delete cascade,
  grade smallint not null check (grade in (2,3)),
  level text not null check (level in ('overall','specific')),
  code text not null,
  title text,
  body text not null,
  sort int not null default 0,
  unique (strand_id, code)
);
create index on public.expectations (parent_id);
create index on public.expectations (grade);

-- Class data (owned by the signed-in teacher)
create table public.students (
  id uuid primary key default gen_random_uuid(),
  owner uuid not null default auth.uid() references auth.users(id) on delete cascade,
  first_name text not null check (char_length(first_name) between 1 and 40),
  label text check (char_length(label) <= 20),
  grade smallint not null check (grade in (2,3)),
  active boolean not null default true,
  created_at timestamptz not null default now()
);
create index on public.students (owner);

create table public.artifacts (
  id uuid primary key default gen_random_uuid(),
  owner uuid not null default auth.uid() references auth.users(id) on delete cascade,
  image_path text not null,
  thumb_path text not null,
  taken_on date not null default current_date,
  note text,
  created_at timestamptz not null default now()
);
create index on public.artifacts (owner, taken_on desc);

create table public.artifact_students (
  artifact_id uuid not null references public.artifacts(id) on delete cascade,
  student_id uuid not null references public.students(id) on delete cascade,
  primary key (artifact_id, student_id)
);
create index on public.artifact_students (student_id);

create table public.artifact_expectations (
  artifact_id uuid not null references public.artifacts(id) on delete cascade,
  expectation_id int not null references public.expectations(id) on delete cascade,
  primary key (artifact_id, expectation_id)
);
create index on public.artifact_expectations (expectation_id);

-- Row-level security
alter table public.subjects enable row level security;
alter table public.strands enable row level security;
alter table public.expectations enable row level security;
alter table public.students enable row level security;
alter table public.artifacts enable row level security;
alter table public.artifact_students enable row level security;
alter table public.artifact_expectations enable row level security;

create policy "read curriculum" on public.subjects for select to authenticated using (true);
create policy "read curriculum" on public.strands for select to authenticated using (true);
create policy "read curriculum" on public.expectations for select to authenticated using (true);

create policy "own students" on public.students for all to authenticated
  using (owner = (select auth.uid())) with check (owner = (select auth.uid()));
create policy "own artifacts" on public.artifacts for all to authenticated
  using (owner = (select auth.uid())) with check (owner = (select auth.uid()));
create policy "own artifact students" on public.artifact_students for all to authenticated
  using (exists (select 1 from public.artifacts a where a.id = artifact_id and a.owner = (select auth.uid())))
  with check (
    exists (select 1 from public.artifacts a where a.id = artifact_id and a.owner = (select auth.uid()))
    and exists (select 1 from public.students s where s.id = student_id and s.owner = (select auth.uid())));
create policy "own artifact expectations" on public.artifact_expectations for all to authenticated
  using (exists (select 1 from public.artifacts a where a.id = artifact_id and a.owner = (select auth.uid())))
  with check (exists (select 1 from public.artifacts a where a.id = artifact_id and a.owner = (select auth.uid())));

-- Private photo bucket; files live under <user id>/...
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('work', 'work', false, 5242880, array['image/jpeg','image/webp']);

create policy "own files read" on storage.objects for select to authenticated
  using (bucket_id = 'work' and (storage.foldername(name))[1] = (select auth.uid())::text);
create policy "own files insert" on storage.objects for insert to authenticated
  with check (bucket_id = 'work' and (storage.foldername(name))[1] = (select auth.uid())::text);
create policy "own files delete" on storage.objects for delete to authenticated
  using (bucket_id = 'work' and (storage.foldername(name))[1] = (select auth.uid())::text);

insert into public.subjects (id, name, curriculum_year, sort) values
  ('language','Language','2023',1),
  ('math','Mathematics','2020',2),
  ('science','Science and Technology','2022',3),
  ('social','Social Studies','2023',4),
  ('hpe','Health and Physical Education','2019',5),
  ('arts','The Arts','2009',6);
