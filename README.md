# Party Snaps

A tiny shared photo wall for one party — think "Instagram, shrunk to a 2-hour room for 10 friends."

![Party Snaps demo](docs/demo.gif)

_Demo: join with the shared password, post photos, and watch the leaderboard change. Guests only see Edit/Delete on their own photos._

## Product thinking

- **Audience:** the host and up to 10 guests at a single event (a birthday, housewarming, team night). They're in the same room, on their own phones, on the same wifi.
- **Why it exists:** photos from a party end up scattered across ten camera rolls and a noisy group chat. This gives everyone one private wall to drop photos into and browse, with no app install and no public posting.
- **Scope (deliberately small):**
  - **One record:** a photo (image + optional caption + who posted it).
  - **One shared action:** add a photo.
  - **One rule:** only signed-in guests can see or add photos. Anyone can add; you can edit the caption of, or delete, only your own.
- **Leaderboard:** a small board shows each guest and how many photos they have posted. The top 3 win 1st, 2nd and 3rd prize. Ties go to whoever reached that count first. Deleting a photo lowers your count.
- **Not included on purpose:** likes, comments, follows, feeds, public sharing.
- **Party lifecycle:** the wall is open for adding photos for 2 hours (`PARTY_HOURS`), then becomes view-only. Guests type any name plus a shared password and party code (defaults: `password` and `123`); the 11th new name is turned away.

## Stack (and why)

| Piece         | Choice                                                                                           | Why                                                                                                       |
| ------------- | ------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------- |
| Server        | Node + Express                                                                                   | Simple, one language                                                                                      |
| Database      | SQLite (Node's built-in `node:sqlite`)                                                           | One file, no install, plenty for 10 people                                                                |
| Login         | Open-ended name + 4-digit personal PIN + one shared password + shared party code, cookie session | Fits a trusted room of friends; no personal accounts to manage                                            |
| Photos        | Stored on disk, served only to signed-in guests                                                  | Photo URLs aren't public                                                                                  |
| Photo cleanup | [`sharp`](https://sharp.pixelplumbing.com/) (native image library, installed by `npm install`)   | Re-encodes every upload on the server to drop EXIF/GPS location data, and rejects files that don't decode |
| Frontend      | Plain HTML/CSS/JS                                                                                | No build step                                                                                             |

Data model: `party`, `users`, `sessions`, `photos` (see `server.js`).

## Run it locally

Needs Node 22.5+. If you already have an older copy, run `npm install` after pulling: `sharp` is a new dependency.

```powershell
npm install
$env:PARTY_NAME = "My Party"   # optional (default: Party Snaps); also PARTY_CODE (default 123) and PARTY_PASSWORD (default password)
npm start
```

Open http://localhost:3000. For guests on the same wifi, give them `http://<your-PC-IP>:3000` (find it with `ipconfig`; Windows may ask to allow Node through the firewall) and the party code.

Set `DATA_DIR` to run a second, separate party alongside the first. Name, code and duration are read only when the database is first created. To start a new party: stop the server first, then run `npm run reset`, then `npm start` again. Reset deletes only the party's database and photos (`party.db`, its `-wal`/`-shm` files and `uploads/`) in the folder `DATA_DIR` points to (or `./data` if it isn't set), so run it with the same `DATA_DIR` as that party. Other files in that folder are left alone. Reset can't reliably tell whether the server is still running, so always stop it before resetting.

## Permissions summary

| Action                  | Who                                                                                                                                                                                                                                                                                        |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Join / sign back in     | Anyone with the password + party code (max 10 names). Reusing a name signs you back in only with that guest's 4-digit PIN (stored hashed). Forgot it? Join under a new name (names are matched ignoring case; a guest from before PINs existed cannot be claimed, so they pick a new name) |
| View wall / photo files | Signed-in guests                                                                                                                                                                                                                                                                           |
| Add photo               | Signed-in guests, while the party is open                                                                                                                                                                                                                                                  |
| See the leaderboard     | Signed-in guests                                                                                                                                                                                                                                                                           |
| Edit caption / delete   | The guest who posted it                                                                                                                                                                                                                                                                    |

Limits: 8 MB per photo, JPG/PNG/WebP/GIF (type checked by file contents), photos are shrunk to 1600px in the browser before upload. The server re-encodes every photo in its own format (JPG, PNG, WebP, GIF) to remove location and other metadata, so guests' photos never reveal where they were taken. Local/LAN use only — it speaks plain HTTP, so don't expose it to the internet as is.
