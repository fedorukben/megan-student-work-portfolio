# Student Work Portfolio

A private, teacher-only portfolio for a Grade 2/3 class in Ontario. Take a photo of
student work, attach it to one or more students (first names only), and tag it with
Ontario curriculum expectations. Filter each student's work by subject, strand,
expectation and date, and see curriculum coverage across the class.

## How it works

- **Front end:** plain HTML/CSS/JS (no build step), hosted on GitHub Pages.
- **Back end:** Supabase project "Student Work Portfolio" (`sotqnwbhozyuhniwtumq`,
  region `ca-central-1`, so data stays in Canada). Postgres for the class list and tags, a
  private Storage bucket (`work`) for photos, and Supabase Auth for sign-in.
- **Security:** every table and the photo bucket use row-level security. A signed-in
  user can only see their own students, work and photos. Photos are only served through
  short-lived signed links. The key in `config.js` is the *publishable* key and is safe
  to be public.
- **Photos:** resized in the browser to about 1600px (plus a 480px thumbnail) and
  re-encoded as JPEG. This keeps storage small and strips EXIF data, including location.
- **Curriculum:** all Grade 2 and 3 overall and specific expectations (630) for Language
  (2023), Mathematics (2020), Science and Technology (2022), Social Studies (2023), Health
  and Physical Education (2019) and The Arts (2009), from Ontario's Curriculum and
  Resources site. The social-emotional learning strands (Math A, HPE A) are hidden by
  default because the Ministry asks schools not to assess them.

**Never commit student data to this repo.** The repo is public. Names and photos live
only in Supabase.

## One-time setup

1. **Create Megan's login.** Supabase dashboard → Authentication → Users → *Add user* →
   *Create new user*. Enter her email and a password, and tick *Auto Confirm User*.
2. **Turn off public sign-ups.** Authentication → Sign In / Providers → turn off
   *Allow new users to sign up*. (Other accounts couldn't see her data anyway, but this
   stops strangers from using storage.)
3. **Turn on GitHub Pages.** Repo → Settings → Pages → *Deploy from a branch* → `main`,
   `/ (root)`. The site will be at `https://fedorukben.github.io/megan-student-work-portfolio/`.
4. **Allow the site URL in Supabase.** Authentication → URL Configuration → set *Site
   URL* to the Pages URL above.
5. **Install on the iPad.** Open the site in Safari → Share → *Add to Home Screen*.

## Using it

- **Students:** paste first names one per line and pick a grade. Add a short label
  (for example a last initial) if two students share a first name. Untick *Active* to
  hide a student who has moved, without losing their work.
- **Add work:** *Take photo* (or choose several from the library), tap the student(s),
  then tick expectations. Search works across all subjects ("fractions", "B2.1").
  Recently used expectations appear as quick chips. *Save & add another* keeps the
  tags and date for the next student.
- **Class page:** type in the search box to find a student (press Enter to open them if
  only one matches). In *Add work*, a "Find a student" box narrows the name chips.
- **Term shortcuts:** *Progress report* (Sep–Nov), *Term 1* (Sep–Jan), *Term 2* (Feb–Jun) and
  the whole school year, on the student page and in Coverage. Tap again to clear. Boards'
  exact dates vary, so adjust From/To if needed.
- **Student page:** filter by subject → strand → expectation and date range.
  *Printable PDF* makes a report of the filtered work (a curriculum summary, then each
  photo with its date, note and full expectation text). It's handy for report cards and
  parent–teacher interviews. *Download photos* zips the original photos.
- **Coverage:** a grid of students × strands / overall / specific expectations, with
  counts. Tap a number to jump to that work.
- **Settings:** download everything (zip with a folder per student and `index.csv`),
  and an end-of-year delete.

## Costs

This runs on Supabase's free plan: 1 GB of photo storage, which is roughly 5,000–6,000
photos at these sizes. Free projects pause after a week with no activity (for example
over summer). Restore the project from the Supabase dashboard, and nothing is lost.
Pro ($25 USD/month) removes the pause and adds daily backups.

- **Keep-alive:** `.github/workflows/keep-supabase-awake.yml` pings the database every
  Monday and Thursday so the project doesn't pause. Check it under the repo's
  **Actions** tab; *Run workflow* triggers it by hand. GitHub emails you if a run fails.
- **Backups:** the Class page shows a reminder when it's been 30 days since the last
  *Download everything* (or if there's never been one). *Remind me next week* snoozes it.
  The date is stored in Supabase, so it's the same on every device.

## Updating the curriculum

Run `scripts/fetch-curriculum.js` in the browser console on dcp.edu.gov.on.ca to get
`curriculum.json`, then load it with `supabase/load-curriculum.sql`. Do this between
school years, because reloading removes existing tags. The full schema is in
`supabase/schema.sql`.

---

Curriculum content © King's Printer for Ontario.
