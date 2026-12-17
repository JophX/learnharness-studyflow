# -*- coding: utf-8 -*-
"""C01: what a student drops into a course folder besides the lecture material (Reglerteknik, RT1101).

Three old exams (one with worked solutions, one in English), a lecture-slides PDF, a lab instruction, and the Canvas
assignments page saved as HTML with its menu, scripts and sidebar still in it. Fictional, original text. The dates in
the Canvas page are the ones scripts' gold file (tests/fixtures/semester-gold/reglerteknik-gold.json) quotes.
"""


def exam(title, intro, questions):
    """questions: (number, points, text, [(part letter, part points, part text)])"""
    h = [f"<h1>{title}</h1>", f"<p>{intro}</p>"]
    for n, pts, text, parts in questions:
        h.append(f"<h2>{n}. ({pts} p)</h2>")
        h.append(f"<p>{text}</p>")
        if parts:
            h.append("<ul>" + "".join(f"<li>({a}) {t} ({p} p)</li>" for a, p, t in parts) + "</ul>")
    return "\n".join(h)


# ---------------------------------------------------------------------------
# Old exam 1: January 2024, Swedish, with a separate solutions file
# ---------------------------------------------------------------------------
TENTA_2024 = exam(
    "Tentamen i Reglerteknik RT1101, 2024-01-12",
    "Tid: 08.00-12.00. Hjälpmedel: kursens formelsamling, miniräknare utan kommunikation, ett handskrivet A4-blad. Totalt 100 poäng. Betyg 3 kräver 50 poäng, betyg 4 kräver 70 poäng och betyg 5 kräver 85 poäng. Motivera alla svar.",
    [
        (1, 10, "Begrepp.", [("a", 5, "Förklara skillnaden mellan öppen styrning (open-loop control) och sluten reglering (closed-loop control).", ), ("b", 5, "Förklara varför återkoppling (feedback) minskar effekten av en störning.")]),
        (2, 15, "Ett system har överföringsfunktionen G(s) = 4/(s + 2).", [("a", 5, "Bestäm systemets pol och statiska förstärkning."), ("b", 5, "Bestäm stegsvaret y(t)."), ("c", 5, "Bestäm tidskonstanten och stegsvarets värde vid t = tidskonstanten.")]),
        (3, 15, "Ett andra ordningens system har G(s) = 9/(s<sup>2</sup> + 2s + 9).", [("a", 5, "Bestäm naturlig frekvens ω<sub>0</sub> och relativ dämpning ζ."), ("b", 5, "Bestäm översläng (overshoot) i stegsvaret."), ("c", 5, "Bestäm polerna och avgör om systemet är stabilt.")]),
        (4, 20, "Det karakteristiska polynomet är s<sup>3</sup> + 2s<sup>2</sup> + 3s + K.", [("a", 10, "Bestäm med Routh-Hurwitz de K för vilka systemet är stabilt."), ("b", 5, "Systemet svänger med konstant amplitud när K har sitt gränsvärde. Bestäm frekvensen."), ("c", 5, "Hur många poler ligger i höger halvplan när K = 8?")]),
        (5, 20, "Processen G(s) = 1/(s + 1) styrs med en P-regulator med förstärkning K i en återkoppling med enhetsåterkoppling.", [("a", 5, "Bestäm det slutna systemets överföringsfunktion."), ("b", 5, "Bestäm det stationära felet för ett enhetssteg."), ("c", 5, "Hur stort måste K vara för att felet ska vara högst 0,05?"), ("d", 5, "Varför tas ofta en integrerande del (I-del) med, och vad händer med det stationära felet?")]),
        (6, 20, "Systemidentifiering. Modellen y = θu + e anpassas med minsta kvadratmetoden (least squares) till mätningarna (u, y) = (1; 2,1), (2; 3,9), (3; 6,2).", [("a", 10, "Ställ upp normalekvationen för θ."), ("b", 5, "Beräkna θ."), ("c", 5, "Beräkna residualerna och visa att deras viktade summa Σ u·e är noll.")]),
    ],
)

SOL_2024 = """
<h1>Lösningsförslag, tentamen i Reglerteknik RT1101, 2024-01-12</h1>
<h2>1. (10 p)</h2>
<p>(a) Vid öppen styrning beräknas styrsignalen utan att utsignalen mäts, så fel i modellen eller störningar korrigeras inte. Vid sluten reglering mäts utsignalen y och jämförs med börvärdet r, och styrsignalen beror på felet e = r - y. (b) Återkopplingen mäter effekten av störningen i y och motverkar den via styrsignalen. Störningens inverkan på utsignalen minskas med faktorn 1/(1 + L), där L är kretsförstärkningen.</p>
<h2>2. (15 p)</h2>
<p>(a) Polen är s = -2. Statisk förstärkning G(0) = 4/2 = 2. (b) Y(s) = 4/(s(s + 2)) = 2/s - 2/(s + 2), så y(t) = 2(1 - e<sup>-2t</sup>). (c) Tidskonstanten är T = 1/2 = 0,5 s. Vid t = T är y = 2(1 - e<sup>-1</sup>) = 2 · 0,632 ≈ 1,26.</p>
<h2>3. (15 p)</h2>
<p>(a) ω<sub>0</sub><sup>2</sup> = 9 ger ω<sub>0</sub> = 3 rad/s. 2ζω<sub>0</sub> = 2 ger ζ = 1/3. (b) Översläng = exp(-πζ/√(1 - ζ<sup>2</sup>)) = exp(-π · 0,333/0,943) = exp(-1,11) ≈ 0,33, alltså 33 procent. (c) s = -1 ± j√8 ≈ -1 ± j2,83. Båda har negativ realdel, så systemet är stabilt.</p>
<h2>4. (20 p)</h2>
<p>(a) Routh-schemat: rad s<sup>3</sup>: 1, 3. Rad s<sup>2</sup>: 2, K. Rad s<sup>1</sup>: (2 · 3 - K)/2 = (6 - K)/2. Rad s<sup>0</sup>: K. Första kolumnen ska vara positiv: 6 - K &gt; 0 och K &gt; 0, alltså 0 &lt; K &lt; 6. (b) Vid K = 6 försvinner s<sup>1</sup>-raden, och hjälppolynomet 2s<sup>2</sup> + 6 = 0 ger s = ±j√3, alltså ω = √3 ≈ 1,73 rad/s. (c) För K = 8 är första kolumnen 1, 2, (6 - 8)/2 = -1, 8. Tecknet byter två gånger, så två poler ligger i höger halvplan.</p>
<h2>5. (20 p)</h2>
<p>(a) T(s) = K/(s + 1 + K). (b) Slutvärdesteoremet ger e(∞) = 1/(1 + K). (c) 1/(1 + K) ≤ 0,05 ger K ≥ 19. (d) En I-del ger oändlig förstärkning vid frekvensen noll, så det stationära felet för ett steg blir noll, förutsatt att det slutna systemet är stabilt.</p>
<h2>6. (20 p)</h2>
<p>(a) Minimera Σ(y<sub>i</sub> - θu<sub>i</sub>)<sup>2</sup>. Derivatan noll ger normalekvationen (Σu<sub>i</sub><sup>2</sup>)θ = Σu<sub>i</sub>y<sub>i</sub>. (b) Σu<sup>2</sup> = 1 + 4 + 9 = 14 och Σuy = 2,1 + 7,8 + 18,6 = 28,5, alltså θ = 28,5/14 ≈ 2,04. (c) Residualerna e = y - θu är 0,064, -0,171 och 0,093. Σ u·e = 0,064 - 0,343 + 0,279 = 0 (avrundningsfel), vilket är normalekvationen.</p>
"""

# ---------------------------------------------------------------------------
# Old exam 2: January 2023, Swedish, no solutions
# ---------------------------------------------------------------------------
TENTA_2023 = exam(
    "Tentamen i Reglerteknik RT1101, 2023-01-14",
    "Tid: 08.00-12.00. Hjälpmedel: formelsamling, miniräknare, ett handskrivet A4-blad. Totalt 100 poäng. Betyg 3 kräver 50 poäng, betyg 4 kräver 70 poäng, betyg 5 kräver 85 poäng.",
    [
        (1, 10, "Rita ett blockschema (block diagram) för ett reglersystem med börvärde r, regulator, process, störning d på processens ingång och utsignal y.", [("a", 5, "Markera reglerfelet e och styrsignalen u."), ("b", 5, "Härled sambandet mellan y, r och d för linjära block.")]),
        (2, 10, "G(s) = 6/(s + 3).", [("a", 5, "Bestäm stegsvaret."), ("b", 5, "Hur lång tid tar det innan svaret nått 95 procent av slutvärdet?")]),
        (3, 20, "Polerna för ett system ligger i -2, -5 och -1 ± j3.", [("a", 5, "Är systemet stabilt?"), ("b", 5, "Vilken pol dominerar stegsvaret och varför?"), ("c", 10, "Skissa stegsvaret och ange ungefärlig översläng och insvängningstid.")]),
        (4, 20, "Karakteristiskt polynom s<sup>3</sup> + 4s<sup>2</sup> + 5s + K.", [("a", 10, "Bestäm de K som ger stabilitet med Routh-Hurwitz."), ("b", 10, "Bestäm K så att systemet har ett polpar på imaginära axeln, och ange polernas lägen.")]),
        (5, 20, "En PID-regulator används för att reglera en ugn.", [("a", 5, "Vad gör P-, I- och D-delen var för sig?"), ("b", 5, "Vad är integratoruppvridning (integrator windup) och hur motverkas den?"), ("c", 10, "Beskriv hur du praktiskt ställer in regulatorn med Ziegler-Nichols stegsvarsmetod.")]),
        (6, 20, "Minsta kvadratmetoden.", [("a", 10, "Anpassa y = θu till (u, y) = (1; 1,8), (2; 4,1), (3; 5,9) och ange θ."), ("b", 10, "Förklara varför minsta kvadratskattningen blir sämre om mätbruset e inte är vitt.")]),
    ],
)

# ---------------------------------------------------------------------------
# Old exam 3: January 2025, English (for the international students), no solutions
# ---------------------------------------------------------------------------
TENTA_2025 = exam(
    "Exam in Automatic Control RT1101 (Reglerteknik), 2025-01-11",
    "Time: 08.00-12.00. Allowed aids: the course formula sheet (formelsamling), a calculator without communication, one handwritten A4 sheet. Total 100 points. Grade 3 needs 50 points, grade 4 needs 70 points and grade 5 needs 85 points. Justify every answer. Svar får skrivas på svenska eller engelska.",
    [
        (1, 12, "Concepts.", [("a", 6, "What is a transfer function, and under what conditions is it defined?"), ("b", 6, "Why can a system with a pole at s = +1 not be stabilised by tuning its gain alone in open loop?")]),
        (2, 13, "G(s) = 10/(s<sup>2</sup> + 4s + 25).", [("a", 5, "Find ω<sub>0</sub> and ζ."), ("b", 4, "Find the poles."), ("c", 4, "Estimate the overshoot of the step response.")]),
        (3, 15, "A heating process has G(s) = 2/(s + 1) and is controlled by a P controller with gain K = 4 (unity feedback).", [("a", 5, "Find the closed-loop transfer function."), ("b", 5, "Find the steady-state error for a unit step."), ("c", 5, "Add an integrator and discuss the effect on stability.")]),
        (4, 20, "Characteristic polynomial s<sup>3</sup> + 3s<sup>2</sup> + 2s + K.", [("a", 10, "Find the range of K for stability with the Routh-Hurwitz criterion."), ("b", 10, "For K = 6, find the frequency of the sustained oscillation.")]),
        (5, 20, "PID control in practice.", [("a", 10, "Explain the effect of increasing K<sub>p</sub>, K<sub>i</sub> and K<sub>d</sub> on rise time, overshoot and steady-state error."), ("b", 10, "A PID controller has Kp = 3, Ti = 2 s and Td = 0,5 s. Write down K<sub>i</sub> and K<sub>d</sub>.")]),
        (6, 20, "System identification.", [("a", 10, "Describe how the least-squares estimate of θ in y = θu + e is derived."), ("b", 10, "Given (u, y) = (1; 0,9), (2; 2,2), (3; 2,8), compute θ and the residuals.")]),
    ],
)

# ---------------------------------------------------------------------------
# Lecture slides as a PDF (text slides exported from PowerPoint)
# ---------------------------------------------------------------------------
F5_SLIDES = [
    ("F5 Frekvenssvar (frequency response)", [
        "Frekvenssvaret G(jω) visar hur systemet förstärker och fasförskjuter en sinussignal",
        "Amplitudförstärkning |G(jω)| och fasvinkel arg G(jω) ritas i ett Bode-diagram",
        "Bode plot: log-skala för ω, dB för förstärkningen (20·log10|G|)",
    ]),
    ("Bode-diagram för 1/(s + 1)", [
        "Under brytfrekvensen ω = 1 rad/s är förstärkningen ungefär 0 dB",
        "Över brytfrekvensen faller den med 20 dB per dekad",
        "Fasen går från 0 till -90 grader, och är -45 grader vid brytfrekvensen",
    ]),
    ("Stabilitetsmarginaler", [
        "Fasmarginalen (phase margin) mäts där |L(jω)| = 1; en rimlig marginal är 45 till 60 grader",
        "Amplitudmarginalen (gain margin) mäts där fasen är -180 grader",
        "Små marginaler ger stor översläng och dålig robusthet mot modellfel",
    ]),
    ("Sammanfattning och nästa gång", [
        "Frekvenssvar och tidssvar hänger ihop: större bandbredd ger snabbare stegsvar",
        "Nästa föreläsning: F6 Regulatordesign. Läs avsnitt 6 i kompendiet före",
        "Laboration 2 bygger på dagens material, se instruktionen på Canvas",
    ]),
]

# ---------------------------------------------------------------------------
# One assignment's instructions
# ---------------------------------------------------------------------------
LAB1_HTML = """
<h1>RT1101 Laboration 1 - Instruktion</h1>
<p>Laborationen genomförs i grupper om två i reglerlabbet, rum E314. Läs hela instruktionen och gör förberedelseuppgifterna innan du kommer. Without the preparation tasks you will be sent home.</p>
<h2>Syfte</h2>
<p>Att undersöka stegsvaret hos ett första och ett andra ordningens system i en riktig processrigg (en vattentank), jämföra det med modellen från övning 1 och bestämma när systemet blir instabilt.</p>
<h2>Förberedelseuppgifter</h2>
<p>1. Bestäm stegsvaret för G(s) = 2/(10s + 1) och rita det. 2. Bestäm med Routh-Hurwitz vilka K som ger ett stabilt slutet system för L(s) = K/(s(s + 2)(s + 5)).</p>
<h2>Genomförande</h2>
<p>Under laborationen kopplar ni en P-regulator till riggen, mäter stegsvaret för tre värden på K och bestämmer tidskonstant, översläng och stationärt fel. Laborationen är mandatory och bedöms med godkänd eller underkänd.</p>
<h2>Redovisning</h2>
<p>Skriv en gemensam laborationsrapport på högst fyra sidor med mätdata, figurer och svar på frågorna. Lämna in rapporten via Canvas. Om rapporten inte godkänns får ni komplettera en gång. Rapporter som saknar förberedelseuppgifterna godkänns inte.</p>
"""

# ---------------------------------------------------------------------------
# The Canvas assignments page, saved from the browser: menu, scripts, sidebar and footer still in
# ---------------------------------------------------------------------------
CANVAS_HTML = """<!DOCTYPE html>
<html lang="sv">
<head>
<meta charset="utf-8">
<title>Uppgifter: RT1101 HT26 Reglerteknik</title>
<link rel="stylesheet" href="https://canvas.example.edu/dist/brandable_css/default/variables-abc123.css">
<script>window.ENV = {"current_user_id": "99812", "FEATURES": {"new_user_tutorial": false}}; var _gaq = _gaq || [];</script>
<script src="https://canvas.example.edu/dist/webpack-production/main-abc.js"></script>
<style>.ic-app-header { background: #1a3a5c; } .menu-item { display:block }</style>
</head>
<body class="with-left-side course-menu-expanded">
<a href="#content" class="screenreader-only">Skip to content</a>
<header class="ic-app-header">
  <nav id="global_nav" aria-label="Global Navigation">
    <ul>
      <li><a href="https://canvas.example.edu/profile">Account</a></li>
      <li><a href="https://canvas.example.edu/">Dashboard</a></li>
      <li><a href="https://canvas.example.edu/courses">Courses</a></li>
      <li><a href="https://canvas.example.edu/calendar">Calendar</a></li>
      <li><a href="https://canvas.example.edu/conversations">Inbox</a></li>
      <li><a href="https://canvas.example.edu/help">Help</a></li>
    </ul>
  </nav>
</header>
<div id="wrapper">
<nav id="left-side" aria-label="Kursmeny">
  <ul id="section-tabs">
    <li><a href="/courses/4417">Startsida</a></li>
    <li><a href="/courses/4417/announcements">Meddelanden</a></li>
    <li><a href="/courses/4417/modules">Moduler</a></li>
    <li><a href="/courses/4417/grades">Betyg</a></li>
    <li><a href="/courses/4417/assignments" class="active">Uppgifter</a></li>
    <li><a href="/courses/4417/files">Filer</a></li>
    <li><a href="/courses/4417/people">Personer</a></li>
  </ul>
</nav>
<main id="content">
<h1>Uppgifter och examination</h1>
<p>Sidan sparades 5 november 2026. Hjälpmedel och betygsgränser finns i kurs-PM:et. Frågor om uppgifterna ställs i diskussionsforumet, inte via mejl.</p>

<h2>Laboration 1: Stabilitet och stegsvar</h2>
<p>Obligatorisk laboration, grupper om två, godkänd/underkänd. Anmälan till laborationsgrupp senast <strong>fredag 4 september 2026 kl 23:59</strong> i <a href="https://canvas.example.edu/courses/4417/groups#lab-signup">anmälan till laborationsgrupper</a>.</p>
<p>Laborationstillfälle: <strong>onsdag 23 september 2026 kl 13:15-15:00</strong>, reglerlabbet, rum E314.</p>
<p>Laborationsrapport lämnas in senast <strong>fredag 2 oktober 2026 kl 17:00</strong>. Komplettering av underkänd rapport senast <strong>fredag 16 oktober 2026 kl 17:00</strong>.</p>
<p>Instruktion: <a href="https://canvas.example.edu/courses/4417/files/88120/download">RT1101 Laboration 1 - Instruktion.pdf</a> och <a href="https://canvas.example.edu/courses/4417/assignments/20311">inlämningssidan för laboration 1</a>. Se också <a href="https://video.example.edu/watch/rt1101-rigg">filmen om processriggen</a> (7 min) före laborationen.</p>

<h2>Laboration 2: Frekvenssvar och regulatorinställning</h2>
<p>Obligatorisk laboration, grupper om två, godkänd/underkänd. Samma grupp som i laboration 1. Laborationstillfälle: <strong>onsdag 14 oktober 2026 kl 13:15-15:00</strong>, reglerlabbet, rum E314.</p>
<p>Rapport senast <strong>fredag 30 oktober 2026 kl 17:00</strong>, komplettering senast <strong>fredag 13 november 2026 kl 17:00</strong>. Inlämning på <a href="https://canvas.example.edu/courses/4417/assignments/20312">inlämningssidan för laboration 2</a>.</p>

<h2>Bonusuppgift: PID-inställning i Python (frivillig)</h2>
<p>Valfri enskild uppgift. Skriv en simulering av en PID-regulator i Python och ställ in den för en given process. Lämnas in senast <strong>tisdag 20 oktober 2026 kl 23:59</strong>. Godkänd bonusuppgift ger upp till 5 bonuspoäng på tentamen i januari 2027; bonuspoängen gäller inte på omtentamen. <a href="https://canvas.example.edu/courses/4417/assignments/20340">Uppgiftssida</a>.</p>

<h2>Tentamen</h2>
<p>Tentamen: <strong>lördag 16 januari 2027 kl 08:00-12:00</strong>, sal Aula. Anmälan senast <strong>måndag 4 januari 2027</strong> i Ladok-portalen. Båda laborationerna ska vara godkända före slutbetyg.</p>
<p>Omtentamen 1: <strong>lördag 10 april 2027 kl 08:00-12:00</strong>, anmälan senast <strong>måndag 29 mars 2027</strong>. Omtentamen 2: datum meddelas senare.</p>
<p>Gamla tentor och lösningsförslag finns i mappen <a href="https://canvas.example.edu/courses/4417/files/folder/Gamla%20tentor">Gamla tentor</a>.</p>
</main>
<aside id="right-side">
  <h2>Kommande</h2>
  <ul><li><a href="https://canvas.example.edu/calendar?event_id=1">Laboration 2 - rapport</a></li><li><a href="https://canvas.example.edu/calendar?event_id=2">Bonusuppgift</a></li></ul>
  <h2>Att göra</h2>
  <p>Inget att göra just nu</p>
</aside>
</div>
<footer>
  <ul><li><a href="https://canvas.example.edu/privacy">Integritetspolicy</a></li><li><a href="https://canvas.example.edu/terms">Användarvillkor</a></li><li>Powered by Canvas LMS</li></ul>
  <p>Tekniska högskolan i Norrby, Institutionen för systemteknik</p>
</footer>
<script>document.querySelectorAll('.menu-item').forEach(function(m){ m.addEventListener('click', function(){ console.log('menu'); }); });</script>
</body>
</html>
"""

EXTRA_DOCS = [
    {"file": "Tenta 2024-01-12.pdf", "kind": "notes_pdf", "title": "Tentamen RT1101 2024-01-12", "content": TENTA_2024},
    {"file": "Tenta 2024-01-12 Lösningar.pdf", "kind": "notes_pdf", "title": "Lösningsförslag RT1101 2024-01-12", "content": SOL_2024},
    {"file": "Tentamen 2023-01-14.pdf", "kind": "notes_pdf", "title": "Tentamen RT1101 2023-01-14", "content": TENTA_2023},
    {"file": "Exam 2025-01-11 (English).pdf", "kind": "notes_pdf", "title": "Exam RT1101 2025-01-11", "content": TENTA_2025},
    {"file": "RT1101 F5 - Frekvenssvar (bilder).pdf", "kind": "slides_pdf", "title": "RT1101 F5 - Frekvenssvar", "content": F5_SLIDES},
    {"file": "RT1101 Laboration 1 - Instruktion.pdf", "kind": "notes_pdf", "title": "RT1101 Laboration 1 - Instruktion", "content": LAB1_HTML},
    {"file": "Canvas - Uppgifter och examination.html", "kind": "html", "title": "Uppgifter: RT1101 HT26 Reglerteknik", "content": CANVAS_HTML},
]
