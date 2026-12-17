# RT1101 Formelsamling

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
