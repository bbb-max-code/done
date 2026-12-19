# Done

Hier hältst du fest, was du an einem Tag erledigt hast, aufgeteilt nach Kategorien und mit Jahresübersicht. Done ist eine reine Web-App ohne Server und ohne fremde Skripte. Die Daten bleiben lokal auf dem Gerät und werden optional verschlüsselt in ein privates GitHub-Repo synchronisiert.

## Einrichtung (ca. 10 Minuten, am Mac)

### 1. Repo für die App (öffentlich)
1. Lege auf GitHub ein neues **öffentliches** Repo an, z. B. `done`.
2. Lade alle Dateien aus diesem Ordner hoch, über *Add file → Upload files*: `index.html`, `app.js`, `app.css`, `sw.js`, `manifest.webmanifest`, `icon-180.png`, `icon-512.png`.
3. Unter *Settings → Pages → Build and deployment* wählst du *Deploy from a branch*, dann `main` und `/ (root)`, und speicherst.
4. Nach etwa einer Minute ist die App unter `https://<dein-user>.github.io/done/` erreichbar.

Im öffentlichen Repo liegt nur Code, keine Daten und kein Schlüssel.

### 2. Repo für die Daten (privat)
1. Lege ein neues **privates** Repo an, z. B. `done-data`, und hake *Add a README* an.
2. Mehr ist nicht nötig. Die Datei `done.json` legt die App selbst an.

### 3. Token anlegen
Gehe zu *GitHub → Settings → Developer settings → Personal access tokens → Fine-grained tokens → Generate new token*.
- **Repository access:** *Only select repositories* → nur `done-data`
- **Permissions → Repository → Contents:** *Read and write*. „Metadata: Read“ kommt automatisch dazu.
- **Expiration:** nach Wunsch. Läuft der Token ab, trägst du in der App einfach einen neuen ein.

### 4. Auf dem iPhone
1. Öffne `https://<dein-user>.github.io/done/` in **Safari**.
2. Tippe auf Teilen → **Zum Home-Bildschirm**.
3. Öffne die App vom Homescreen und trage unter **Einstellungen → Sync mit GitHub** Folgendes ein: Benutzer, `done-data`, den Token und eine Passphrase.

### 5. Auf dem Mac (optional)
Öffne dieselbe URL im Browser und gib denselben Benutzer, dasselbe Repo, einen Token (derselbe oder ein zweiter) und **dieselbe Passphrase** ein. Danach sind beide Geräte synchron.

## Bedienung
- **Antippen:** als erledigt markieren. Nochmal tippen nimmt es zurück.
- **Lange drücken** (am Mac: Rechtsklick): Notiz hinzufügen.
- **‹ ›:** zwischen Tagen wechseln, um etwas nachzutragen. Am Mac gehen auch die Pfeiltasten.
- **Zählt automatisch auch als:** Eine Kategorie kann andere automatisch mit abhaken (einstellbar unter Einstellungen → Kategorie). Nimmst du sie zurück, verschwinden die mit abgehakten auch wieder, außer sie haben eine Notiz oder waren schon vorher abgehakt.
- **Start-Kategorien** sind neutral (Sport, Arbeit, Lesen, Kochen, Freunde, Haushalt). Deine eigenen Kategorien liegen verschlüsselt in der Datei im Repo. Verbindet sich ein neues Gerät mit einer vorhandenen Datei, verwirft es die unbenutzten Start-Kategorien und übernimmt die aus der Datei.
- **Übersicht:** Woche, Monat oder Jahr. Zeigt die Tage pro Kategorie, sortiert nach Häufigkeit; in der Woche zusätzlich Mo–So. Tippst du eine Kategorie an, siehst du den Jahreskalender, dort per Tipp auf einen Tag die Notiz.
- **Trends:** 3, 6 oder 12 Monate. Pro Kategorie die Tage pro Woche (Balken) und der Durchschnitt über 4 Wochen (Linie), aufgeteilt in „Nimmt zu“, „Nimmt ab“ und „Stabil“. Verglichen wird das letzte Viertel des Zeitraums mit dem Viertel davor, ab ±0,5 Tagen pro Woche gilt es als Veränderung. Nur abgeschlossene Wochen zählen.
- **Einstellungen:** Kategorien anlegen, umbenennen, umfärben, sortieren oder archivieren und festlegen, welche andere Kategorie automatisch mit abgehakt wird. Außerdem gibt es dort den CSV-Export.

## Sicherheit
- **Im Repo** liegt nur `done.json` mit `{kdf, iv, ct}`. Der Schlüssel wird mit PBKDF2-SHA256 (600.000 Iterationen, zufälliges Salt) aus der Passphrase abgeleitet, verschlüsselt wird mit AES-256-GCM. Weder GitHub noch jemand mit dem Token kann den Inhalt lesen. Jeder Sync ist ein Commit, sodass du gleichzeitig eine Versionshistorie bekommst.
- **Die Passphrase** verlässt das Gerät nie. Gespeichert wird nur der daraus abgeleitete Schlüssel. **Vergisst du die Passphrase**, kannst du kein neues Gerät mehr verbinden. Die Daten auf deinen bereits verbundenen Geräten bleiben zwar erhalten, du solltest dann aber per CSV oder Backup exportieren. Am besten legst du die Passphrase in deinen Passwortmanager.
- **Auf dem Gerät** liegen die Einträge, der Token und der Schlüssel im Browser-Speicher (localStorage) der App. Wer dein entsperrtes iPhone hat, sieht die App ohnehin.
- **CSP:** Erlaubt sind nur eigene Dateien und `api.github.com`. Es gibt kein `innerHTML`, keine CDNs und kein Tracking.
- **Gemeinsamer Origin:** Alle Pages-Seiten unter `<dein-user>.github.io` teilen sich denselben Browser-Speicher. Wenn du dort noch andere Projekte mit fremdem JavaScript hostest, nimm für Done besser eine eigene Subdomain (Custom Domain in den Pages-Einstellungen).
- **Daten-Repo muss privat bleiben:** Die App prüft die Sichtbarkeit beim Verbinden und vor jedem Sync. Ist das Repo öffentlich, liest und schreibt sie nichts und meldet einen Sync-Fehler.
- **Kein Einbetten:** In einem fremden iframe zeigt die App nur einen Hinweis (Schutz gegen Clickjacking, da GitHub Pages keinen `frame-ancestors`-Header erlaubt).
- **Backup einlesen** ergänzt nur fehlende Einträge und Kategorien, nach einer Vorschau mit Bestätigung. Vorhandenes wird nicht geändert, Löschungen aus der Datei und Zeitstempel in der Zukunft werden ignoriert.
- **Offline-Cache:** Der Service Worker cacht nur die App-Dateien selbst.

## Updates
Lade die geänderten Dateien ins App-Repo hoch und setze dabei `VERSION` oben in `app.js` auf Datum und Uhrzeit der Änderung. Welcher Stand auf einem Gerät läuft, steht ganz unten in den Einstellungen. Die App holt sie sich im Hintergrund und zeigt sie beim nächsten Öffnen an. GitHub Pages cacht allerdings bis zu 10 Minuten. Die Daten sind davon nicht betroffen.
