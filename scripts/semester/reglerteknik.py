# -*- coding: utf-8 -*-
"""Fiktivt kursmaterial: Reglerteknik (RT1101), Tekniska högskolan i Norrby.

Testdata för en studieapp. Allt innehåll är originaltext.
"""

# ---------------------------------------------------------------------------
# 1. Kurs-PM (docx)
# ---------------------------------------------------------------------------
KURS_PM = [
    ("h1", "RT1101 Reglerteknik - Kurs-PM"),
    ("p", "Tekniska högskolan i Norrby. Kurskod RT1101, 6 högskolepoäng. Kursen ges under höstterminen och är obligatorisk för civilingenjörsprogrammen i teknisk fysik och i maskinteknik."),

    ("h2", "Syfte och lärandemål"),
    ("p", "Reglerteknik (automatic control) handlar om hur man får ett dynamiskt system att bete sig som man vill, trots störningar och osäkerhet i modellen. Kursen ger en grundläggande uppsättning begrepp och metoder för analys och syntes av system med återkoppling (feedback). Efter genomgången kurs ska du kunna:"),
    ("p", "1. Beskriva ett reglersystem med blockschema (block diagram) och förklara skillnaden mellan öppen styrning (open-loop control) och sluten reglering (closed-loop control)."),
    ("p", "2. Ställa upp och använda överföringsfunktioner (transfer functions) samt bestämma poler, nollställen och stegsvar (step response) för första och andra ordningens system."),
    ("p", "3. Avgöra stabilitet (stability) hos ett återkopplat system, både med polplacering och med Routh-Hurwitz kriterium."),
    ("p", "4. Dimensionera och trimma en PID-regulator (PID controller) och förklara fenomenet integratoruppvridning (integrator windup)."),
    ("p", "5. Analysera system i frekvensplanet med Bodediagram (Bode plot) och bestämma fas- och amplitudmarginal."),
    ("p", "6. Arbeta med tillståndsmodeller (state-space models), linearisera olinjära system kring en jämviktspunkt och konstruera tillståndsåterkoppling med polplacering (pole placement)."),
    ("p", "7. Skatta enkla modeller ur mätdata med minsta kvadratmetoden (least squares) och diskutera hur mätbrus påverkar en reglerkrets."),

    ("h2", "Förkunskaper"),
    ("p", "Du bör ha läst envariabelanalys, linjär algebra (matriser, egenvärden och egenvektorer) och grundläggande differentialekvationer. Vi repeterar Laplacetransformen (Laplace transform) kort på föreläsning 2, men räknar med att du har sett komplexa tal tidigare. Kunskaper i Matlab eller Python är en fördel inför laborationerna."),

    ("h2", "Föreläsningar"),
    ("p", "Kursen har åtta föreläsningar om två timmar vardera. Anteckningar och bilder läggs ut på kursens lärplattform senast dagen före varje föreläsning."),
    ("p", "F1 - Introduktion och återkoppling. Reglerproblemet, öppen och sluten reglering, blockscheman, känslighet för störningar."),
    ("p", "F2 - Laplacetransform och överföringsfunktioner. Poler och nollställen, första ordningens system, slutvärdesteoremet."),
    ("p", "F3 - Stabilitet och poler. Stabilitetsbegreppet, polernas läge, koppling till egenvärden hos systemmatrisen A, karakteristisk ekvation för det slutna systemet."),
    ("p", "F4 - PID-reglering. P-, I- och D-delen, trimning enligt Ziegler-Nichols, integratoruppvridning."),
    ("p", "F5 - Frekvenssvar och Bodediagram. Frekvensfunktionen, fas- och amplitudmarginal, Nyquists stabilitetskriterium i översikt."),
    ("p", "F6 - Tillståndsmodeller och linjärisering. Från differentialekvation till tillståndsform, linjärisering kring en jämviktspunkt, styrbarhet."),
    ("p", "F7 - Tillståndsåterkoppling och observatörer. Polplacering, observatör (observer) för skattning av ej mätbara tillstånd."),
    ("p", "F8 - Systemidentifiering och repetition. Minsta kvadratmetoden, modellfel, robusthet och sammanfattning inför tentamen."),

    ("h2", "Övningar"),
    ("p", "Tre räkneövningar, var och en om två timmar, med uppgifter som delas ut i förväg."),
    ("p", "Övning 1 - Stabilitet och stegsvar (efter F3). Poler, stabilitet, slutvärdesteoremet och förstärkningsintervall för en P-reglerad krets."),
    ("p", "Övning 2 - Frekvenssvar och PID (efter F5). Bodediagram, marginaler och trimning av PID-regulatorer."),
    ("p", "Övning 3 - Tillståndsmodeller (efter F7). Linjärisering, polplacering och observatörer."),

    ("h2", "Laborationer"),
    ("p", "Kursen innehåller två obligatoriska laborationer som genomförs i grupper om två studenter i reglerlabbet. Laborationerna bedöms med godkänd eller underkänd. Anmälan sker via lärplattformen under kursens första vecka."),
    ("p", "Laboration 1 - PID-reglering. Du trimmar en PID-regulator för en motordriven skiva, jämför Ziegler-Nichols trimning med egen trimning och undersöker integratoruppvridning när styrsignalen mättas."),
    ("p", "Laboration 2 - Tillståndsåterkoppling. Du bygger en tillståndsåterkoppling med observatör för ett kulbalanssystem, placerar polerna och jämför med simulering. Förberedelseuppgifter ska vara lösta före laborationstillfället."),

    ("h2", "Examination"),
    ("p", "Kursen examineras genom en skriftlig tentamen och två godkända laborationer. Tentamen är fyra timmar lång och skrivs under tentamensperioden. Datum, tid och sal finns i tentamensschemat; vi anger dem inte här eftersom schemat kan ändras. Tillåtna hjälpmedel är kursens formelsamling, en miniräknare utan kommunikationsmöjligheter samt ett handskrivet A4-blad."),
    ("p", "Tentamen ger 100 poäng. Betyg 3 kräver 50 poäng, betyg 4 kräver 70 poäng och betyg 5 kräver 85 poäng. Båda laborationerna måste vara godkända innan slutbetyg registreras. Omtentamen erbjuds vid två tillfällen under läsåret."),

    ("h2", "Litteratur"),
    ("p", "Kursboken är Kompendium i reglerteknik, utgivet av Institutionen för systemteknik vid Tekniska högskolan i Norrby. Kompendiet finns som pdf på lärplattformen och kan skrivas ut på institutionens tryckeri. Som komplement rekommenderas en valfri lärobok i grundläggande reglerteknik, till exempel någon av de standardböcker som finns på biblioteket. Kursens formelsamling delas ut på tentamen."),

    ("h2", "Kontakt"),
    ("p", "Kursansvarig och examinator är docent Mikael Strandberg, rum B 3042, e-post mikael.strandberg@norrby.example. Övningsledare är doktorand Elin Wahlgren. Laborationsassistent är Jonas Lindfors. Frågor om kursinnehållet ställs helst i diskussionsforumet på lärplattformen, så att alla kan ta del av svaret. Mottagningstid är torsdagar 13.15-14.00 eller efter överenskommelse."),
]

# ---------------------------------------------------------------------------
# 2. F1 (notes_pdf)
# ---------------------------------------------------------------------------
F1_HTML = """
<h1>F1 - Introduktion och återkoppling</h1>

<h2>Vad är reglerteknik?</h2>
<p>Reglerteknik (automatic control) handlar om att få ett system att uppföra sig som vi vill utan att en människa behöver ingripa hela tiden. Exempel finns överallt: termostaten i ett element, farthållaren i en bil, autopiloten i ett flygplan, och regleringen av pH-värdet i en process i en fabrik. Gemensamt för alla är att något ska hållas nära ett önskat värde trots att omgivningen hela tiden försöker rubba det.</p>
<p>Det system vi vill påverka kallas process (plant). Processens utsignal y är den storhet vi vill kontrollera, till exempel bilens hastighet. Processen påverkas av en styrsignal u (control signal), till exempel gaspådraget. Det önskade värdet på utsignalen kallas börvärde (reference) och betecknas r. Dessutom verkar oftast en störning (disturbance) d på systemet, till exempel en uppförsbacke eller motvind.</p>

<h2>Öppen styrning och sluten reglering</h2>
<p>Vid öppen styrning (open-loop control) beräknas styrsignalen utan att man tittar på resultatet. Ett exempel är en brödrost med tidur: den ger värme i två minuter oavsett om brödet blivit rostat eller inte. Metoden fungerar bara om vi har en mycket bra modell av processen och om inga oväntade störningar uppträder.</p>
<p>Vid sluten reglering (closed-loop control) mäts utsignalen och jämförs med börvärdet. Skillnaden e = r - y kallas reglerfel (control error) och används för att beräkna styrsignalen. Att föra tillbaka mätningen av y till ingången kallas återkoppling (feedback). Regulatorn F beräknar u utifrån e, och processen G reagerar på u. Det slutna systemet fortsätter alltså att korrigera tills felet är litet.</p>

<h2>Blockschema</h2>
<p>Ett blockschema (block diagram) är en grafisk beskrivning av hur signaler flödar mellan delsystem. Varje block representerar en överföringsfunktion, pilarna är signaler och en summationspunkt visar addition eller subtraktion. I det enklaste återkopplade systemet går signalen r genom en summationspunkt där y dras ifrån, sedan genom regulatorn F och därefter genom processen G, och utsignalen y förs tillbaka till summationspunkten. Produkten L(s) = F(s)G(s) kallas kretsförstärkning (loop gain).</p>
<p>Om vi lägger en störning d på processens utsignal gäller y = G u + d. Med u = F(r - y) får vi y = GF(r - y) + d, vilket ger</p>
<p>y = [L/(1 + L)] r + [1/(1 + L)] d.</p>
<p>Funktionen T = L/(1 + L) kallas komplementära känslighetsfunktionen (complementary sensitivity function) och beskriver hur väl y följer r. Funktionen S = 1/(1 + L) kallas känslighetsfunktionen (sensitivity function) och beskriver hur mycket störningen d tar sig igenom. Det gäller alltid att S + T = 1.</p>

<h2>Exempel: farthållare</h2>
<p>Vi modellerar en bils hastighet v i km/h statiskt (alltså när allt har stabiliserat sig) som v = 2u - d, där u är gaspådraget i procent och d är en störning i km/h. Förstärkningen 2 betyder att varje procent gas ger 2 km/h. Vi vill ha börvärdet r = 90 km/h.</p>
<p>Öppen styrning: med d = 0 behövs u = 90/2 = 45 procent gas. Kommer bilen sedan in i en uppförsbacke som motsvarar d = 10 km/h, ligger styrsignalen kvar på 45 procent och hastigheten blir v = 2 · 45 - 10 = 80 km/h. Felet är 10 km/h, och ingen justerar något.</p>
<p>Sluten reglering: vi inför en proportionell regulator (P-regulator) u = K<sub>p</sub>(r - v) med K<sub>p</sub> = 9 procent per km/h. Kretsförstärkningen blir L = K<sub>p</sub> · 2 = 18. Insättning ger v = 2 · 9 (r - v) - d, alltså v(1 + 18) = 18r - d och</p>
<p>v = (18/19) r - (1/19) d.</p>
<p>Med r = 90 och d = 10 blir v = 1620/19 - 10/19 = 1610/19 ≈ 84,74 km/h. Utan backen vore hastigheten 1620/19 ≈ 85,26 km/h, så backens bidrag till hastighetsfallet är bara 10/19 ≈ 0,53 km/h i stället för 10 km/h. Störningen har dämpats med faktorn 1 + L = 19.</p>
<p>Observera att hastigheten ändå ligger 4,7 km/h under börvärdet även utan backe. Det är ett stationärt fel (steady-state error) som är typiskt för ren P-reglering, och som vi tar bort med integrerande verkan i föreläsning 4.</p>

<h2>Varför minskar återkoppling störningar?</h2>
<p>Förklaringen ligger i formeln för S. När kretsförstärkningen L är stor är S = 1/(1 + L) liten, och då påverkar störningen utsignalen lite. Intuitivt: om störningen drar ned y blir felet e större, regulatorn ökar u, och det motverkar störningens effekt. I exemplet ovan är S = 1/19 ≈ 0,053.</p>
<p>Återkoppling gör också systemet mindre känsligt för modellfel. Anta att processens förstärkning i själva verket är 1,6 i stället för 2 (20 procent lägre). Vid öppen styrning faller hastigheten med 20 procent. I det slutna systemet är L = 9 · 1,6 = 14,4 och T = 14,4/15,4 ≈ 0,935 i stället för 18/19 ≈ 0,947, alltså en förändring på bara cirka 1,3 procent.</p>

<h2>Priset för återkoppling: brus och stabilitet</h2>
<p>Återkoppling är inte gratis. Mätningen av y innehåller mätbrus (measurement noise) n, som ofta kan modelleras som normalfördelat brus (Gaussian noise) med medelvärde noll. Med brus på sensorn blir utsignalen y = T r + S d - T n. Eftersom S + T = 1 kan vi inte göra både S och T små vid samma frekvens: bra störundertryckning kräver stor L, medan bra brusundertryckning kräver liten L. Konstruktionen av en regulator är därför alltid en kompromiss.</p>
<p>Ett större problem är att för hög förstärkning kan göra systemet instabilt (unstable): styrsignalen överkompenserar, felet byter tecken och svängningarna växer. Stabilitet är ämnet för föreläsning 3. Redan nu kan vi notera att en reglerkrets inte bara ska vara snabb och noggrann utan framför allt stabil.</p>

<h2>Sammanfattning</h2>
<ul>
<li>Sluten reglering använder en mätning av utsignalen för att beräkna styrsignalen; öppen styrning gör det inte.</li>
<li>Reglerfelet är e = r - y och kretsförstärkningen är L = FG.</li>
<li>Utsignalen ges av y = T r + S d - T n med S = 1/(1 + L), T = L/(1 + L) och S + T = 1.</li>
<li>Stor L ger litet S och därmed god störundertryckning, men kan hota stabiliteten och förstärker brus.</li>
</ul>
"""

# ---------------------------------------------------------------------------
# 3. F2 (notes_pdf)
# ---------------------------------------------------------------------------
F2_HTML = """
<h1>F2 - Laplacetransform och överföringsfunktioner</h1>

<h2>Laplacetransformen</h2>
<p>För att kunna räkna på dynamiska system utan att lösa differentialekvationer för hand varje gång använder vi Laplacetransformen (Laplace transform). Den överför en tidsfunktion f(t), definierad för t ≥ 0, till en funktion av den komplexa variabeln s enligt</p>
<p>F(s) = ∫ f(t) e<sup>-st</sup> dt, där integralen går från 0 till oändligheten.</p>
<p>Transformen är linjär, och dess viktigaste egenskap är att derivering i tiden blir multiplikation med s. För derivatan gäller L{f'(t)} = sF(s) - f(0). Därför blir en differentialekvation med konstanta koefficienter en algebraisk ekvation i s. Några transformpar som vi använder hela kursen:</p>
<ul>
<li>enhetssteg 1 (för t ≥ 0) har transformen 1/s</li>
<li>ramp t har transformen 1/s<sup>2</sup></li>
<li>e<sup>-at</sup> har transformen 1/(s + a)</li>
<li>sin(ωt) har transformen ω/(s<sup>2</sup> + ω<sup>2</sup>)</li>
<li>cos(ωt) har transformen s/(s<sup>2</sup> + ω<sup>2</sup>)</li>
</ul>
<p>Eftersom en integration i tiden motsvarar division med s kan ett steg ses som en integrerad impuls, och en ramp som en integrerad stegfunktion, vilket förklarar att 1/s<sup>2</sup> hör till rampen.</p>

<h2>Överföringsfunktionen</h2>
<p>En överföringsfunktion (transfer function) G(s) är kvoten mellan utsignalens och insignalens Laplacetransformer när alla begynnelsevärden är noll: G(s) = Y(s)/U(s). Den beskriver systemets dynamik fullständigt för linjära tidsinvarianta system. Tar vi Laplacetransformen av en differentialekvation, till exempel</p>
<p>y'' + 3y' + 2y = u,</p>
<p>med nollvärden i begynnelsen får vi (s<sup>2</sup> + 3s + 2)Y(s) = U(s) och därmed G(s) = 1/(s<sup>2</sup> + 3s + 2). Överföringsfunktionen är en kvot av två polynom, G(s) = B(s)/A(s).</p>
<p>Seriekopplade system multipliceras: G(s) = G<sub>1</sub>(s)G<sub>2</sub>(s). Det är en stor fördel jämfört med tidsdomänen, där en sådan koppling skulle kräva en faltning (convolution).</p>

<h2>Poler och nollställen</h2>
<p>Rötterna till nämnarpolynomet A(s) = 0 kallas systemets poler (poles), och rötterna till täljarpolynomet B(s) = 0 kallas nollställen (zeros). Polerna bestämmer systemets egenrörelse, alltså hur det beter sig utan insignal. Varje reell pol -a bidrar med en term e<sup>-at</sup> i svaret, och ett komplext polpar bidrar med en svängning. Nollställena påverkar hur de olika termerna viktas.</p>
<p>Exempel: G(s) = (s + 1)/((s + 2)(s + 3)) har ett nollställe i s = -1 och poler i s = -2 och s = -3. Partialbråksuppdelning av stegsvaret ger Y(s) = G(s)/s = (1/6)/s + (1/2)/(s + 2) - (2/3)/(s + 3), så y(t) = 1/6 + (1/2)e<sup>-2t</sup> - (2/3)e<sup>-3t</sup>. Kontroll: y(0) = 1/6 + 1/2 - 2/3 = 0, som det ska vara för ett system med ett pol-överskott på ett.</p>

<h2>Första ordningens system</h2>
<p>Ett första ordningens system har överföringsfunktionen G(s) = K/(Ts + 1). Här är K den statiska förstärkningen (static gain) och T tidskonstanten (time constant). Polen ligger i s = -1/T.</p>
<p>Vi tar differentialekvationen 2y' + y = 3u. Laplacetransform ger (2s + 1)Y = 3U, alltså G(s) = 3/(2s + 1), med K = 3 och T = 2 s. Polen ligger i s = -0,5. Insignalen är ett enhetssteg, U(s) = 1/s, så</p>
<p>Y(s) = 3/(s(2s + 1)) = 3/s - 6/(2s + 1) = 3/s - 3/(s + 0,5),</p>
<p>vilket ger stegsvaret y(t) = 3(1 - e<sup>-t/2</sup>). Vi läser av några värden:</p>
<ul>
<li>t = T = 2 s: y = 3(1 - e<sup>-1</sup>) ≈ 1,90, alltså 63 procent av slutvärdet 3</li>
<li>t = 3T = 6 s: y = 3(1 - e<sup>-3</sup>) ≈ 2,85, alltså 95 procent</li>
<li>t = 4T = 8 s: y = 3(1 - e<sup>-4</sup>) ≈ 2,95, alltså 98 procent</li>
</ul>
<p>Tidskonstanten är alltså den tid det tar för stegsvaret att nå 63 procent av slutvärdet. Tumregeln är att svaret är i praktiken framme efter 3 till 4 tidskonstanter. Ju längre till vänster polen ligger, desto snabbare är systemet.</p>
<p>Tidskonstanten kan också skattas ur mätdata. Har vi uppmätt ett stegsvar kan vi anpassa parametrarna K och T med minsta kvadratmetoden (least squares), alltså välja de värden som minimerar summan av de kvadrerade avvikelserna mellan modell och mätpunkter. Detta är ett enkelt exempel på systemidentifiering, som vi återkommer till i föreläsning 8.</p>

<h2>Slutvärdesteoremet</h2>
<p>Slutvärdesteoremet (final value theorem) säger att om y(t) har ett gränsvärde när t går mot oändligheten, så gäller</p>
<p>lim y(t) (t → ∞) = lim sY(s) (s → 0).</p>
<p>Villkoret är att alla poler till sY(s) ligger strikt i vänster halvplan. Tillämpat på stegsvaret för G(s) blir slutvärdet lim s · G(s)/s = G(0), alltså den statiska förstärkningen. För exemplet ovan: G(0) = 3/(2 · 0 + 1) = 3, vilket stämmer med vårt stegsvar.</p>
<p>Varning: satsen får inte användas blint. Tar vi Y(s) = 1/(s<sup>2</sup> + 1), som motsvarar sin(t), är sY(s) = s/(s<sup>2</sup> + 1) med poler på imaginära axeln. Formeln skulle ge 0, men sin(t) har inget gränsvärde.</p>

<h2>Sammanfattning</h2>
<ul>
<li>Laplacetransformen gör derivering till multiplikation med s och differentialekvationer till algebra.</li>
<li>G(s) = Y(s)/U(s) med begynnelsevärden noll; poler är nämnarens och nollställen täljarens rötter.</li>
<li>För G(s) = K/(Ts + 1) är stegsvaret K(1 - e<sup>-t/T</sup>) och 63 procent nås vid t = T.</li>
<li>Slutvärdesteoremet kräver att polerna till sY(s) ligger i vänster halvplan.</li>
</ul>
"""

# ---------------------------------------------------------------------------
# 4. F3 (notes_pdf)
# ---------------------------------------------------------------------------
F3_HTML = """
<h1>F3 - Stabilitet och poler</h1>

<h2>Vad menas med stabilitet?</h2>
<p>Stabilitet (stability) är den viktigaste egenskapen hos ett reglersystem. Ett linjärt system kallas asymptotiskt stabilt (asymptotically stable) om utsignalen går mot noll för alla begynnelsevillkor när insignalen är noll. Ett annat begrepp är insignal-utsignalstabilitet (BIBO stability, bounded input bounded output): en begränsad insignal ger alltid en begränsad utsignal. För de system vi studerar, med rationella överföringsfunktioner, är de två begreppen ekvivalenta så länge inga pol-nollställekancelleringar döljer instabila moder.</p>
<p>Ett system som varken avtar eller växer, till exempel en odämpad svängning, kallas marginellt stabilt (marginally stable). Det räknas inte som stabilt i praktiken, eftersom en liten störning eller ett litet modellfel kan göra det instabilt.</p>

<h2>Polernas läge avgör</h2>
<p>Svaret från ett linjärt system är en summa av termer som hör till polerna. En reell pol i s = p ger en term e<sup>pt</sup>, och ett komplext polpar s = σ ± jω ger en term e<sup>σt</sup> cos(ωt + φ). Termen avtar om realdelen är negativ och växer om den är positiv. Därför gäller:</p>
<ul>
<li>Systemet är asymptotiskt stabilt om och endast om alla poler har negativ realdel, alltså ligger i vänster halvplan.</li>
<li>Om någon pol har positiv realdel är systemet instabilt.</li>
<li>Poler på imaginära axeln (och inga i höger halvplan) ger marginell stabilitet, om polerna är enkla.</li>
</ul>
<p>Exempel: G(s) = 1/(s - 1) har polen s = 1 och stegsvaret y(t) = e<sup>t</sup> - 1 växer utan gräns. Systemet G(s) = 1/(s + 1) har polen s = -1 och är stabilt.</p>

<h2>Koppling till tillståndsmodellen</h2>
<p>Många system beskrivs i tillståndsform (state-space form):</p>
<p>dx/dt = Ax + Bu, y = Cx + Du.</p>
<p>Här är x tillståndsvektorn, A en kvadratisk matris (systemmatrisen) och B, C, D matriser av lämpliga storlekar. Överföringsfunktionen är G(s) = C(sI - A)<sup>-1</sup>B + D, och nämnaren blir determinanten det(sI - A). Polerna är alltså lika med egenvärdena (eigenvalues) till A, det vill säga lösningarna till den karakteristiska ekvationen det(sI - A) = 0.</p>
<p>Exempel: A = [[0, 1], [-2, -3]] ger det(sI - A) = s(s + 3) + 2 = s<sup>2</sup> + 3s + 2 = (s + 1)(s + 2). Egenvärdena är -1 och -2, så systemet är stabilt. Egenvektorerna ger de riktningar i tillståndsrummet längs vilka rörelsen är en ren exponentialfunktion.</p>
<p>Detta samband är också grunden för stabilitetsanalys av olinjära system. Vi linjäriserar (linearize) systemet kring en jämviktspunkt och studerar egenvärdena till Jacobi-matrisen. Ett inverterat pendel med längd 1 m har efter linjärisering egenvärdena ±√(g/l) = ±√9,81 ≈ ±3,13, och eftersom ett av dem är positivt är den övre jämviktspunkten instabil. Linjärisering behandlar vi utförligt i föreläsning 6.</p>

<h2>Komplexa poler: oscillation och dämpning</h2>
<p>Ett standardsystem av andra ordningen skrivs</p>
<p>G(s) = ω<sub>0</sub><sup>2</sup> / (s<sup>2</sup> + 2ζω<sub>0</sub>s + ω<sub>0</sub><sup>2</sup>).</p>
<p>Här är ω<sub>0</sub> den odämpade egenfrekvensen (natural frequency) och ζ relativa dämpningen (damping ratio). För 0 &lt; ζ &lt; 1 är polerna komplexa: s = -ζω<sub>0</sub> ± jω<sub>0</sub>√(1 - ζ<sup>2</sup>). Realdelen -ζω<sub>0</sub> bestämmer hur snabbt svängningen dör ut, och imaginärdelen ω<sub>d</sub> = ω<sub>0</sub>√(1 - ζ<sup>2</sup>) är den dämpade vinkelfrekvensen. Stegsvarets översläng (overshoot) är exp(-πζ/√(1 - ζ<sup>2</sup>)).</p>
<p>Genomräknat exempel: ω<sub>0</sub> = 2 rad/s och ζ = 0,25. Nämnaren blir s<sup>2</sup> + 2 · 0,25 · 2 s + 4 = s<sup>2</sup> + s + 4. Rötterna är s = (-1 ± √(1 - 16))/2 = -0,5 ± j√3,75 ≈ -0,5 ± j1,94.</p>
<ul>
<li>Dämpad vinkelfrekvens: ω<sub>d</sub> = 2 · √(1 - 0,0625) = 2 · 0,968 ≈ 1,94 rad/s.</li>
<li>Periodtid: 2π/ω<sub>d</sub> ≈ 3,24 s.</li>
<li>Envelopp: e<sup>-0,5t</sup>, tidskonstant 2 s, så svängningen har klingat ut efter ungefär 4/(ζω<sub>0</sub>) = 8 s (2 procents kriterium).</li>
<li>Översläng: exp(-π · 0,25/0,968) = exp(-0,811) ≈ 0,444, alltså cirka 44 procent.</li>
</ul>
<p>Med ζ = 1 får vi en dubbelpol på reella axeln och ingen svängning. Med ζ = 0 ligger polerna på imaginära axeln, och systemet svänger för alltid. Med negativ dämpning växer svängningen.</p>

<h2>Det slutna systemets karakteristiska ekvation</h2>
<p>Stabilitet hos en reglerkrets avgörs av det slutna systemets poler, inte av processens. Med regulatorn F(s) och processen G(s) i en enkel återkoppling är det slutna systemets överföringsfunktion FG/(1 + FG). Nämnaren ger den karakteristiska ekvationen</p>
<p>1 + F(s)G(s) = 0.</p>
<p>Alla lösningar ska ligga i vänster halvplan. Exempel: processen G(s) = 1/(s(s + 2)) är ensam marginellt stabil (pol i origo) och regleras med F = K. Då gäller 1 + K/(s(s + 2)) = 0, alltså s<sup>2</sup> + 2s + K = 0 med rötterna s = -1 ± √(1 - K).</p>
<ul>
<li>K = 0,75: rötterna -0,5 och -1,5, ingen svängning.</li>
<li>K = 1: dubbelpol i -1, kritisk dämpning.</li>
<li>K = 5: rötterna -1 ± j2. Här är ω<sub>0</sub> = √5 ≈ 2,24 och ζ = 1/√5 ≈ 0,447.</li>
</ul>
<p>Eftersom koefficienterna i ett andragradspolynom alla måste vara positiva för stabilitet räcker K &gt; 0 här. För polynom av högre grad behövs Routh-Hurwitz kriterium, som vi använder på övning 1.</p>

<h2>Sammanfattning</h2>
<ul>
<li>Asymptotisk stabilitet kräver att alla poler har negativ realdel.</li>
<li>Polerna är egenvärdena till A; kontrollera dem via det(sI - A) = 0.</li>
<li>Komplexa poler -ζω<sub>0</sub> ± jω<sub>d</sub> ger dämpad oscillation; mindre ζ ger större översläng.</li>
<li>Det slutna systemets stabilitet avgörs av rötterna till 1 + F(s)G(s) = 0.</li>
</ul>
"""

# ---------------------------------------------------------------------------
# 5. F4 PID (pptx)
# ---------------------------------------------------------------------------
F4_SLIDES = [
    ("PID-reglering: översikt", [
        "PID-regulatorn (PID controller) är den vanligaste regulatorn i industrin",
        "Styrsignalen byggs av tre delar: proportionell, integrerande och deriverande",
        "u(t) = Kp·e(t) + Ki·∫e dt + Kd·de/dt, där e = r - y är reglerfelet",
        "Ekvivalent form: u = Kp(e + (1/Ti)∫e dt + Td·de/dt) med Ki = Kp/Ti och Kd = Kp·Td",
    ]),
    ("P-delen: proportionell verkan", [
        "P-delen (proportional part) ger en styrsignal proportionell mot det aktuella felet",
        "Högre Kp ger snabbare svar och mindre fel, men sämre dämpning och risk för instabilitet",
        "Ren P-reglering lämnar ett stationärt fel (steady-state error) för de flesta processer",
        "Exempel: G(s) = 2/(s + 1) med Kp = 4 ger L(0) = 8 och stationärt fel 1/(1 + 8) = 0,11",
    ]),
    ("I-delen: integrerande verkan", [
        "I-delen (integral part) summerar felet över tiden: u = Ki·∫e dt",
        "Så länge felet inte är noll fortsätter integralen att ändras, så styrsignalen vilar inte",
        "Integrerande verkan tar därför bort det stationära felet vid steg i r och d",
        "Priset är långsammare, mer svängande svar; Ti anger hur snabbt I-delen verkar",
    ]),
    ("D-delen: deriverande verkan", [
        "D-delen (derivative part) reagerar på felets förändringshastighet: u = Kd·de/dt",
        "Fungerar som en prediktion och ökar dämpningen, vilket minskar översläng",
        "Förstärker högfrekvent mätbrus kraftigt; i praktiken filtreras derivatan",
        "Derivering av börvärdessteg ger spikar, så D verkar ofta bara på mätsignalen y",
    ]),
    ("Numeriskt exempel: P mot PI", [
        "Process G(s) = 2/(s + 1), steg i börvärdet r = 1",
        "P-regulator Kp = 4: L(s) = 8/(s + 1), slutet system 8/(s + 9), y(∞) = 8/9 ≈ 0,89",
        "PI-regulator Kp = 4, Ti = 1 s: F(s) = 4(s + 1)/s, så L(s) = 8/s",
        "Slutna systemet 8/(s + 8): pol i -8, tidskonstant 0,125 s, y(∞) = 1 utan fel",
    ]),
    ("Trimning med Ziegler-Nichols", [
        "Ziegler-Nichols slutna metod: sätt Ti = ∞, Td = 0 och höj Kp tills loopen precis svänger",
        "Läs av den kritiska förstärkningen Ku och svängningens periodtid Tu",
        "PID-parametrar: Kp = 0,6·Ku, Ti = Tu/2, Td = Tu/8",
        "Exempel: Ku = 10 och Tu = 2 s ger Kp = 6, Ti = 1 s, Td = 0,25 s, alltså Ki = 6 och Kd = 1,5",
        "Metoden ger ofta snabb men dåligt dämpad reglering, och finjusteras i praktiken",
    ]),
    ("Integratoruppvridning (windup)", [
        "Aktuatorn har gränser, till exempel gaspådrag 0-100 procent (saturation)",
        "Vid mättning fortsätter integralen att växa trots att styrsignalen inte kan öka",
        "Integratoruppvridning (integrator windup) ger stor översläng när felet väl byter tecken",
        "Åtgärder: begränsa integralen (clamping) eller back-calculation med återmatning av mättningsskillnaden",
    ]),
    ("Sammanfattning och praktiska råd", [
        "P ger snabbhet, I tar bort stationärt fel, D ger dämpning",
        "Börja med P, lägg till I för noggrannhet, och D bara om processen kräver dämpning",
        "Filtrera derivatan och inför anti-windup i alla regulatorer med mättande aktuator",
        "Laboration 1 tillämpar allt detta på en motordriven skiva",
    ]),
]

# ---------------------------------------------------------------------------
# 6. Övning 1 (notes_pdf)
# ---------------------------------------------------------------------------
OVN1_HTML = """
<h1>Övning 1 - Stabilitet och stegsvar</h1>

<p>Övningsbladet till övning 1 behandlar poler (poles), stabilitet (stability), stegsvar (step response) och slutvärdesteoremet (final value theorem). Lösningar finns direkt efter varje uppgift, men försök lösa uppgiften själv först. Polerna till ett system är rötterna till nämnarpolynomet i överföringsfunktionen (transfer function), förutsatt att täljare och nämnare saknar gemensamma faktorer.</p>

<h2>Uppgift 1: Poler och nollställen</h2>
<p>Bestäm poler och nollställen för G(s) = (s + 3)/((s + 1)(s + 4)(s<sup>2</sup> + 2s + 5)) och avgör om systemet är stabilt.</p>
<p>Lösning: Täljaren s + 3 = 0 ger ett nollställe i s = -3. Nämnaren har faktorerna s + 1 = 0, alltså s = -1, och s + 4 = 0, alltså s = -4. Andragradsfaktorn s<sup>2</sup> + 2s + 5 = 0 har rötterna s = (-2 ± √(4 - 20))/2 = -1 ± j2. Polerna är alltså -1, -4 och -1 ± j2. Alla har negativ realdel, så systemet är asymptotiskt stabilt. Det komplexa polparet har ω<sub>0</sub> = √5 ≈ 2,24 och ζ = 1/√5 ≈ 0,45, så svaret innehåller en dämpad svängning.</p>

<h2>Uppgift 2: Stabilitet hos polynom</h2>
<p>Avgör stabiliteten för system med följande karakteristiska polynom: (a) s<sup>2</sup> + 4s + 3, (b) s<sup>2</sup> - s + 2, (c) s<sup>2</sup> + 4, (d) s<sup>3</sup> + s<sup>2</sup> + 2s + 8.</p>
<p>Lösning:</p>
<ul>
<li>(a) s<sup>2</sup> + 4s + 3 = (s + 1)(s + 3). Rötterna är -1 och -3, så systemet är stabilt.</li>
<li>(b) Koefficienten -1 är negativ, så systemet kan inte vara stabilt. Rötterna är s = (1 ± √(1 - 8))/2 = 0,5 ± j1,32, med positiv realdel. Instabilt, med växande svängning.</li>
<li>(c) s<sup>2</sup> + 4 = 0 ger s = ±j2. Polerna ligger på imaginära axeln, så systemet är marginellt stabilt med en svängning på 2 rad/s utan dämpning.</li>
<li>(d) För ett tredjegradspolynom s<sup>3</sup> + a<sub>2</sub>s<sup>2</sup> + a<sub>1</sub>s + a<sub>0</sub> kräver Routh-Hurwitz att alla koefficienter är positiva och att a<sub>2</sub>a<sub>1</sub> &gt; a<sub>0</sub>. Här är a<sub>2</sub> = 1, a<sub>1</sub> = 2 och a<sub>0</sub> = 8. Alla är positiva, men 1 · 2 = 2 &lt; 8. Villkoret bryts, så systemet är instabilt.</li>
</ul>

<h2>Uppgift 3: Stegsvar</h2>
<p>(a) Ett system har överföringsfunktionen G(s) = 5/(s + 2). Bestäm stegsvaret, tidskonstanten och värdet vid t = 1 s. (b) Bestäm för G(s) = 4/(s<sup>2</sup> + 2s + 4) polerna, relativa dämpningen och översläng i stegsvaret.</p>
<p>Lösning: (a) Skriv G(s) = 5/(s + 2) = 2,5/(0,5s + 1), så K = 2,5 och T = 0,5 s. Med U(s) = 1/s är Y(s) = 5/(s(s + 2)) = 2,5/s - 2,5/(s + 2), vilket ger y(t) = 2,5(1 - e<sup>-2t</sup>). Vid t = 1 s är y(1) = 2,5(1 - e<sup>-2</sup>) = 2,5 · 0,8647 ≈ 2,16. Slutvärdet är 2,5, och 95 procent av det nås efter 3T = 1,5 s.</p>
<p>(b) Jämför med standardformen: ω<sub>0</sub><sup>2</sup> = 4 ger ω<sub>0</sub> = 2, och 2ζω<sub>0</sub> = 2 ger ζ = 0,5. Polerna är s = -1 ± j√3 ≈ -1 ± j1,73. Den statiska förstärkningen är G(0) = 4/4 = 1. Översläng = exp(-π · 0,5/√(1 - 0,25)) = exp(-π · 0,5/0,866) = exp(-1,814) ≈ 0,163, alltså cirka 16 procent. Toppen når alltså ungefär 1,16.</p>

<h2>Uppgift 4: Slutvärdesteoremet</h2>
<p>(a) Bestäm slutvärdet av y(t) om Y(s) = (6s + 4)/(s(s<sup>2</sup> + 5s + 4)). (b) Visa att slutvärdesteoremet ger fel svar för Y(s) = 2/(s(s - 1)).</p>
<p>Lösning: (a) Nämnaren s<sup>2</sup> + 5s + 4 = (s + 1)(s + 4) har rötterna -1 och -4, så sY(s) = (6s + 4)/(s<sup>2</sup> + 5s + 4) har alla poler i vänster halvplan, och satsen får användas. Slutvärdet är lim sY(s) när s går mot 0, alltså 4/4 = 1.</p>
<p>(b) Formeln ger lim sY(s) = lim 2/(s - 1) = -2. Men sY(s) har polen s = 1 i höger halvplan, så villkoret är inte uppfyllt. Partialbråk ger Y(s) = -2/s + 2/(s - 1) och y(t) = -2 + 2e<sup>t</sup>, som växer mot oändligheten. Gränsvärdet existerar inte, och -2 är ett meningslöst svar.</p>

<h2>Uppgift 5: Systemmatrisen</h2>
<p>Avgör stabiliteten för dx/dt = Ax med (a) A = [[0, 1], [-4, -2]] och (b) A = [[1, 2], [3, 0]].</p>
<p>Lösning: Egenvärdena (eigenvalues) ges av det(sI - A) = 0. (a) det(sI - A) = s(s + 2) + 4 = s<sup>2</sup> + 2s + 4, med rötterna s = -1 ± j√3. Realdelen är -1, så systemet är stabilt med dämpad svängning. (b) det(sI - A) = (s - 1)s - 6 = s<sup>2</sup> - s - 6 = (s - 3)(s + 2). Egenvärdena är 3 och -2. Ett positivt egenvärde ger tillväxt som e<sup>3t</sup> i motsvarande egenriktning, så systemet är instabilt. Kontroll: spåret av A är 1 = 3 + (-2) och determinanten är -6 = 3 · (-2), vilket stämmer med egenvärdena.</p>

<h2>Uppgift 6: P-reglering och förstärkningsintervall</h2>
<p>Processen G(s) = 1/((s + 1)(s + 2)(s + 3)) regleras med en P-regulator F(s) = K i en enkel återkoppling. Bestäm för vilka K &gt; 0 det slutna systemet är stabilt, och bestäm det stationära felet för ett enhetssteg när K = 12.</p>
<p>Lösning: Det slutna systemets karakteristiska ekvation är 1 + KG(s) = 0, vilket med nämnaren multiplicerad ger (s + 1)(s + 2)(s + 3) + K = 0. Utveckling av produkten: (s + 1)(s + 2) = s<sup>2</sup> + 3s + 2, och multiplicerat med (s + 3) fås s<sup>3</sup> + 6s<sup>2</sup> + 11s + 6. Polynomet är alltså</p>
<p>s<sup>3</sup> + 6s<sup>2</sup> + 11s + (6 + K).</p>
<p>Enligt Routh-Hurwitz krävs att alla koefficienter är positiva, vilket ger 6 + K &gt; 0, och att a<sub>2</sub>a<sub>1</sub> &gt; a<sub>0</sub>, alltså 6 · 11 = 66 &gt; 6 + K. Detta ger K &lt; 60. Systemet är stabilt för 0 &lt; K &lt; 60.</p>
<p>Gränsfallet K = 60 ger s<sup>3</sup> + 6s<sup>2</sup> + 11s + 66 = (s + 6)(s<sup>2</sup> + 11), med rötterna -6 och ±j√11 ≈ ±j3,32. Vid K = 60 är systemet marginellt stabilt och svänger med vinkelfrekvensen 3,32 rad/s, vilket gör K = 60 till den kritiska förstärkningen Ku.</p>
<p>För det stationära felet gäller att slutna systemets statiska förstärkning är KG(0)/(1 + KG(0)), där G(0) = 1/6. För K = 12 är KG(0) = 2, så y(∞) = 2/3 och felet blir e(∞) = 1 - 2/3 = 1/3. Allmänt är e(∞) = 1/(1 + K/6) = 6/(6 + K). Med K = 12 får vi 6/18 = 1/3, vilket stämmer. Felet kan göras mindre genom att höja K, men aldrig bli noll med ren P-reglering, och när K närmar sig 60 blir svaret mycket svängigt. Integrerande verkan (föreläsning 4) löser detta.</p>
"""

# ---------------------------------------------------------------------------
# 7. Formelsamling (md)
# ---------------------------------------------------------------------------
FORMELSAMLING_MD = """# RT1101 Formelsamling

Formelsamlingen får användas på tentamen. Beteckningar: s är Laplacevariabeln, y utsignal, u insignal, r börvärde, e = r - y reglerfel.

## Laplacetransform

Den **Laplacetransform** (Laplace transform) av f(t) för t ≥ 0 är F(s) = ∫ f(t) e^(-st) dt, integrerad från 0 till oändligheten.

- Derivata: L{f'(t)} = sF(s) - f(0)
- Integral: L{∫ f dt} = F(s)/s
- Enhetssteg: 1/s
- Ramp t: 1/s²
- e^(-at): 1/(s + a)
- t·e^(-at): 1/(s + a)²
- sin(ωt): ω/(s² + ω²)
- cos(ωt): s/(s² + ω²)

**Slutvärdesteoremet** (final value theorem): lim y(t) när t → ∞ är lika med lim sY(s) när s → 0, förutsatt att alla poler till sY(s) ligger i vänster halvplan.

**Begynnelsevärdesteoremet** (initial value theorem): y(0+) = lim sY(s) när s → ∞.

## Överföringsfunktion, poler och nollställen

En **överföringsfunktion** (transfer function) är G(s) = Y(s)/U(s) = B(s)/A(s) med begynnelsevärden noll.

- **Poler** (poles): rötter till A(s) = 0
- **Nollställen** (zeros): rötter till B(s) = 0
- **Statisk förstärkning** (static gain): G(0)
- Seriekoppling: G = G1·G2

## Återkoppling

För en enkel återkoppling med regulator F och process G är **kretsförstärkningen** (loop gain) L = FG.

- Slutna systemet: T = L/(1 + L) (**komplementära känslighetsfunktionen**, complementary sensitivity function)
- **Känslighetsfunktionen** (sensitivity function): S = 1/(1 + L)
- S + T = 1
- Utsignal med störning d på utgången och mätbrus n: y = T·r + S·d - T·n
- **Karakteristisk ekvation** (characteristic equation): 1 + F(s)G(s) = 0

## Första ordningens system

G(s) = K/(Ts + 1), där **K** är den statiska förstärkningen (static gain) och **T** är **tidskonstanten** (time constant).

- Pol: s = -1/T
- Stegsvar: y(t) = K(1 - e^(-t/T))
- t = T: 63 % av slutvärdet; t = 3T: 95 %; t = 4T: 98 %

## Andra ordningens system

G(s) = ω0² / (s² + 2ζω0·s + ω0²), med **egenfrekvens** (natural frequency) ω0 och **relativ dämpning** (damping ratio) ζ.

- Poler: s = -ζω0 ± jω0·√(1 - ζ²) för 0 < ζ < 1
- Dämpad frekvens: ωd = ω0·√(1 - ζ²)
- **Översläng** (overshoot): M = exp(-πζ/√(1 - ζ²))
- Topptid: tp = π/ωd
- Insvängningstid (2 %): ca 4/(ζω0)
- ζ = 1: dubbelpol (kritisk dämpning); ζ > 1: två reella poler

## Stabilitet

Ett system är **asymptotiskt stabilt** (asymptotically stable) om och endast om alla poler har negativ realdel.

- Poler på imaginära axeln (enkla): **marginell stabilitet** (marginal stability)
- Någon pol med positiv realdel: instabilt
- **Routh-Hurwitz** för andra graden s² + a1·s + a0: stabilt om a1 > 0 och a0 > 0
- Tredje graden s³ + a2·s² + a1·s + a0: stabilt om alla a > 0 och a2·a1 > a0

## Tillståndsmodell

**Tillståndsform** (state-space form): dx/dt = Ax + Bu, y = Cx + Du.

- Överföringsfunktion: G(s) = C(sI - A)^(-1)·B + D
- Poler = **egenvärden** (eigenvalues) till A: det(sI - A) = 0
- För en 2x2-matris: s² - spår(A)·s + det(A) = 0
- **Linjärisering** (linearization) kring jämvikt: A = ∂f/∂x och B = ∂f/∂u beräknade i jämviktspunkten

## PID-regulator

En **PID-regulator** (PID controller) finns i flera former.

- Parallellform: u = Kp·e + Ki·∫e dt + Kd·de/dt
- Standardform: u = Kp(e + (1/Ti)∫e dt + Td·de/dt)
- Samband: Ki = Kp/Ti och Kd = Kp·Td
- Överföringsfunktion: F(s) = Kp(1 + 1/(Ti·s) + Td·s)

**Ziegler-Nichols slutna metod**: med kritisk förstärkning Ku och periodtid Tu gäller

- P: Kp = 0,5·Ku
- PI: Kp = 0,45·Ku, Ti = Tu/1,2
- PID: Kp = 0,6·Ku, Ti = Tu/2, Td = Tu/8

**Integratoruppvridning** (integrator windup) uppstår när en integrerande regulator driver en mättad aktuator; motverkas med anti-windup (clamping eller back-calculation).

## Systemidentifiering

**Minsta kvadratmetoden** (least squares): välj parametrarna θ som minimerar summan av (y_k - φ_kᵀθ)² över alla mätpunkter. Normalekvationerna är (ΦᵀΦ)θ = Φᵀy.
"""

# ---------------------------------------------------------------------------
DOCS = [
    {
        "file": "RT1101 Kurs-PM.docx",
        "kind": "docx",
        "title": "RT1101 Kurs-PM",
        "content": KURS_PM,
    },
    {
        "file": "RT1101 F1 - Introduktion och återkoppling.pdf",
        "kind": "notes_pdf",
        "title": "RT1101 F1 - Introduktion och återkoppling",
        "content": F1_HTML,
    },
    {
        "file": "RT1101 F2 - Laplacetransform och överföringsfunktioner.pdf",
        "kind": "notes_pdf",
        "title": "RT1101 F2 - Laplacetransform och överföringsfunktioner",
        "content": F2_HTML,
    },
    {
        "file": "RT1101 F3 - Stabilitet och poler.pdf",
        "kind": "notes_pdf",
        "title": "RT1101 F3 - Stabilitet och poler",
        "content": F3_HTML,
    },
    {
        "file": "RT1101 F4 - PID-reglering.pptx",
        "kind": "pptx",
        "title": "RT1101 F4 - PID-reglering",
        "content": F4_SLIDES,
    },
    {
        "file": "RT1101 Övning 1 - Stabilitet och stegsvar.pdf",
        "kind": "notes_pdf",
        "title": "RT1101 Övning 1 - Stabilitet och stegsvar",
        "content": OVN1_HTML,
    },
    {
        "file": "RT1101 Formelsamling.md",
        "kind": "md",
        "title": "RT1101 Formelsamling",
        "content": FORMELSAMLING_MD,
    },
]
