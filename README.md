# jellyfin-torrent-agent

Jellyfin, w którym filmy i seriale pobiera za Ciebie agent Claude Code.

Wpisujesz tytuł na stronie głównej Jellyfina. Claude Code na domowym PC rozpoznaje, czy to film, czy serial, wyszukuje wydania i pokazuje kilka propozycji z uwagami. Wybierasz jedną, a Claude pobiera ją do biblioteki i dogrywa napisy angielskie i polskie zsynchronizowane z plikiem. Postęp, kroki i log agenta widać na żywo w Jellyfinie.

```
Jellyfin (web) ──REST──► torrent-app ◄──long-poll── agent-runner.py ──► claude -p (skill „pobieranie”)
                              ▲                                              │
                              └──────────── MCP „ui” (/mcp/<zadanie>) ───────┘
```

## Co jest w repo

| Katalog | Co to jest | Zmiany względem oryginału |
|---|---|---|
| [`torrent-app/`](torrent-app) | Node.js (Express, WebTorrent): wyszukiwanie w kilku źródłach, pobieranie, napisy, zadania agenta i serwer MCP; skrypty instalacji na PC i VPS, runner agenta, skill Claude Code | cały projekt |
| [`jellyfin/`](jellyfin) | serwer Jellyfin 10.11.11 | `Jellyfin.Api/Controllers/TorrentSearchController.cs`: endpointy `/TorrentSearch/*` przekazujące do torrent-app |
| [`jellyfin-web/`](jellyfin-web) | klient web Jellyfin 10.11.11 | `src/components/torrentsearch/`: sekcja „Pobierz z Claude” na stronie głównej |
| [`jellyfin-androidtv/`](jellyfin-androidtv) | aplikacja Android TV / Fire TV 0.19.10 | `ui/torrents/`: ekran „Torrenty” w górnym pasku |

Forki to pełne źródła oficjalnych wydań z naszymi zmianami. Obraz Dockera z Jellyfinem bierze oficjalny `jellyfin/jellyfin:10.11.11` i podmienia w nim `Jellyfin.Api.dll` oraz `jellyfin-web` zbudowane z tych katalogów.

## Jak uruchomić

- **Domowy PC (Arch Linux)**: Jellyfin, torrent-app i agent Claude. Instrukcja: [torrent-app/docs/SETUP-PC.md](torrent-app/docs/SETUP-PC.md).
- **Lokalnie do testów** (Docker): `torrent-app/deploy/dev/start.sh`. Jellyfin będzie pod `http://localhost:8096/jellyfin`.
- **Sam torrent-app**: `cd torrent-app && npm install && npm start`.

Agent wymaga zainstalowanego i zalogowanego Claude Code na koncie, które uruchamia usługę `torrent-agent`.

## Licencje

`jellyfin/`, `jellyfin-web/` i `jellyfin-androidtv/` to forki projektów [Jellyfin](https://github.com/jellyfin) na licencji GPL-2.0 (pliki `LICENSE` w tych katalogach). Zmiany w nich są na tej samej licencji.

Projekt jest do użytku prywatnego. Pobieraj tylko treści, do których masz prawa.
