# Pinnow Walk – Weltkarte, Am See 16, Flurstück 89 und Dorfstraße 2

**Aufruf:** https://bunwichtig.github.io/pinnowwalk/ – die Startseite bietet die Auswahl:

- **Weltkarte** (`welt.html`): 14 × 14 km rund um den Pinnower See als grobe Pixelgrafik. Gelände (DGM1, 10-m-Raster),
  alle LoD2-Gebäude, höchstens ein Baum je 25 × 25 m (aus dem nDOM), Bodenfarben als 4-m-Pixel (aus nDOM, DGM und den
  Farben des Luftbilds abgeleitet; das Luftbild selbst wird nicht gezeigt). Die Karte liegt in 1-km-Kacheln unter
  `data/welt/`; geladen wird nur der Umkreis von 3 km, Bäume bis 1,5 km. Erzeugt mit `python3 tools/build_world.py`.
- **Am See 16 mit Umgebung** (`umgebung.html`, `js/area.js`): das Haus mit 100 m Umkreis bis zum See, alle
  LoD2-Häuser, Bewuchs aus dem nDOM als Blöcke an der gemessenen Kronenoberfläche (wie bei der Dorfstraße 2), Weg
  „Am See“ (OSM), Ufer mit Schilf, Steg und die Dinge von den Fotos. Dachfarben und Baumfarben aus dem Luftbild
  abgeleitet, Bodenarten (Wiese, trockene Wiese, offener Boden, Sandweg) ebenfalls; das Luftbild selbst wird nicht
  gezeigt. Nach den Fotos: eigenes Haus dunkelbraunes Holz mit dunklen Schindeln, Wohnhäuser cremegelbe
  Holzverschalung, Schuppen dunkelbraune Bretter, Kiefern mit oranger Rinde oben, Lattenzaun zum Sandweg,
  Bretterzaun zum Nachbarn, Baustelle auf der 89. Startpunkte 16 oder 89 (`?ort=89`). Erzeugt mit `python3 tools/build_area.py` → `data/umgebung.json`.
- **Dioramen** (`diorama.html?ort=16`, `?ort=89` bzw. `?ort=dorf2`), siehe unten.
- **Farbball Pinnow** (`dorf.html`): Mehrspieler-Farbballspiel im echten Dorf (Daten wie das Diorama `dorf2`), Grafik im Stil
  von Post-Aipocalypse (`js/look.js`: Nebel in Schwaden, Himmel, Glühen, Filmkurve, Gras und Laub im Wind; Stimmungen `L`,
  Grafik leicht/stark `G`).
  - **Ganze Gemeinde** (`js/gemeinde.js`, Daten `data/gemeinde/`): Die Welt reicht bis zur Gemeindegrenze von Pinnow
    (OSM-Relation 449934, 18,8 km² mit Godern und Neu Godern). 250-m-Kacheln mit Gelände (DGM1 auf 2 m), Bodenart, LoD2-Häusern
    (Dachfarbe aus dem Luftbild), Bäumen und Büschen aus dem nDOM, Straßen und Wegen aus OSM und Seen. Geladen wird nur der
    Umkreis des Spielers (Stark 620 m, Leicht 320 m), in der Ferne gröber (Raster 2/4/8/16 m, Fenster und Laub nur nah).
    Die feinen 100 m um die Dorfstraße 2 bleiben wie bisher. An der Grenze steht ein leuchtender Vorhang, dahinter geht es nicht
    weiter (auch nicht fliegend). Startorte liegen im Dorf (bis 260 m um die Dorfstraße 2). Die kleine Karte zeigt die Gemeinde
    rund um den Spieler. Erzeugt mit `python3 tools/build_gemeinde.py`.
  - **Fenster und Türen** (`buildWindows` in `js/dorf.js`): an jedem LoD2-Haus wenige Fenster in unterschiedlicher Größe,
    nicht im Raster, mit Rahmen, Sprossen, Fensterbank; Klinkerhäuser mit dunkelbraunen Rahmen und Stichbogen, Giebelfenster,
    eine Haustür mit Stufe je Wohnhaus. Wände, an die ein Nachbarhaus grenzt, bleiben zu. Abends brennt in manchen Fenstern Licht.
  - **Dorfstraße nach Straßenfotos** (`data/strassenfotos.json`): Entlang der fotografierten 300 m Dorfstraße (vom Ortseingang
    bis hinter die Kirche) sind 21 Häuser, 34 Bäume und die Dinge am Rand nach Fotos von Panoramax gestaltet, stilisiert und nach
    Augenmaß, ohne Fototexturen. Je LoD2-Haus-ID: Wand (`brick` oder Farbe), Dach (`tile`, `dark`, `moss` oder Farbe), Fensterrahmen,
    Haustür zur Straße, Gauben, Fachwerkgiebel, alte Sprossenfenster oder Kirchenfenster, farbige Wandfläche. Die Straßenseite eines
    Hauses ergibt sich aus der Fotostrecke (`street`). Häuser ohne Eintrag behalten die Regeln. Baumarten: `linde`, `obst`, `fichte`,
    `thuja`, `mistel` (lichte Krone mit Mistelkugeln); Bäume ohne Eintrag im Streifen von 35 m an der Straße bekommen ihre Art nach
    der Form aus dem nDOM, alle übrigen bleiben wie bisher. Dazu Tempo-30-Schild, Fahrradbügel, Hecke, einarmige Laternen, gelbe
    Findlinge, Feldsteinmauern, Latten- und Eisenzaun. Weitere Straßen folgen mit eigenen Handyfotos (jedes Haus einmal schräg von
    vorn, mit Standort). Google Street View wird nicht verwendet (die Nutzungsbedingungen verbieten Abzeichnen und 3D-Modelle).
  - **Spiel** (`js/together.js`): Jeder gegen jeden oder Team Rot gegen Blau, Runden 3/5/10 Minuten (15 Treffer gewinnen
    vorzeitig), 3 Lebenspunkte, Kopftreffer zählen doppelt, nach 4 s ohne Treffer kommt Leben zurück, 3 s raus und
    Neustart an einem freien Ort (im Team in der eigenen Hälfte). Countdown, Trefferliste (`Tab` groß), Meldungen, Endwertung.
  - **Werfen** (`js/paint.js`): Stock in der Hand, Farbbälle im Bogen, Farbtank mit 8 Bällen, der sich nachfüllt. Farbe bleibt
    überall: Flecken schmiegen sich an den Boden, laufen an Wänden herunter, liegen auf Dächern, das Gras färbt sich
    (Farbkarte), Spritzer beim Aufprall. Hecken und Kronen schlucken Bälle (Deckung).
  - **Figuren** (`js/avatar.js`): Menschen mit Gelenken und prozeduraler Animation (Gehen, Rennen, Ducken, Klettern, Werfen,
    Zucken, Umfallen); Farbe klebt auf Kleidung und Haut und läuft nach unten. Bewegungen werden 110 ms verzögert zwischen
    den empfangenen Lagen überblendet (flüssig trotz 20 Nachrichten/s).
  - **Bewegung**: `C`/`Strg` ducken (kleiner, langsamer), Leertaste an einer Hauswand halten = klettern, oben aufs Dach und
    über die Dächer laufen, Wartehäuschen und Terrasse begehbar.
  - **Ton** (`js/audio.js`): alle Geräusche live erzeugt, räumlich (`M` = Ton aus).
  - **Start, Lobby und Chat wie BombRe** (`css/menu.css`): Startseite mit Name, Farbe, Raum, Passwort (🎲), „So funktioniert es“,
    Rangliste und Technik-Erklärung; Lobby als Karten (Chat, Mitspieler mit Ping, 💤 AFK, Name ändern, Einladen mit Link und QR-Code,
    Spielmodus, Rangliste, Verlassen). Chat über den Gastgeber (neue Mitspieler bekommen die letzten 20 Nachrichten), im Spiel unten
    links (Enter = schreiben), Popups abschaltbar, auf dem Handy als Knopf mit Zähler. Rangliste (Siege, Treffer, Runden) im
    localStorage, beim Beitreten zusammengeführt. Countdown-Kreis und Pausenkarte wie bei BombRe. Fliegen ist zu Beginn aus.
    WebRTC über PeerJS, kein eigener Server; der Gastgeber-Tab muss offen bleiben. Testen in zwei Tabs ohne Netz: `dorf.html?local`.
- **Computer:** ins Bild klicken, Maus = umsehen, `W A S D` = gehen, `Shift` = schneller, `Leertaste` = springen,
  `F` = fliegen (`Leertaste`/`C` hoch/runter), `U` = Übersicht, `H` = Terrasse, `Esc` = Maus freigeben.
- **Handy/Tablet:** linke Seite ziehen = gehen, rechte Seite ziehen = umsehen.
- Klick in die kleine Karte: dorthin gehen.

## Technik
HTML, CSS, JavaScript mit [three.js](https://threejs.org) (MIT). Alle Daten stecken in `data/am-see-16.json` und `data/am-see-89.json` (Flurstück 111/89, schräg gegenüber; Auswahl auf der Startseite oder per `?ort=89`),
erzeugt mit `tools/build_data.py` (Python):

```
pip install -r tools/requirements.txt
python3 tools/build_data.py
```

## Datenquellen
Geobasisdaten des LAiV M-V: **© GeoBasis-DE/M-V 2026** (ALKIS, DGM1, nDOM, LoD2), frei nutzbar mit Quellenvermerk,
Bezug über [GeoPortal.MV](https://www.geoportal-mv.de) bzw. www.geodaten-mv.de.

Straßenfotos der Dorfstraße (Vorlage für Häuser, Bäume und Dinge in `data/strassenfotos.json`): Fotograf „!i!“,
[Panoramax](https://api.panoramax.xyz/api/collections/61bd2b9b-8f48-4135-a65a-fc1b1dc9f977) (Instanz panoramax.openstreetmap.fr),
15.11.2025, Lizenz [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/). Die Fotos selbst sind nicht im Spiel.
