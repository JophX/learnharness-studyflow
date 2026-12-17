#!/usr/bin/env python
"""Generate a small synthetic study library (6 documents) for testing document
import and cross-document concept linking.

Run:  C:\\Python311\\python.exe -I scripts\\make-sample-library.py
Writes only into tests/fixtures/study-library/ (relative to the repo root).
All content is original teaching text written for this fixture.
"""
import os
import re
import warnings
import zipfile
from xml.sax.saxutils import escape

warnings.filterwarnings("ignore")
import fitz  # PyMuPDF

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.normpath(os.path.join(HERE, "..", "tests", "fixtures", "study-library"))
os.makedirs(OUT, exist_ok=True)

ARIAL = r"C:\Windows\Fonts\arial.ttf"
ARIAL_B = r"C:\Windows\Fonts\arialbd.ttf"
ARIAL_I = r"C:\Windows\Fonts\ariali.ttf"
ARIAL_BI = r"C:\Windows\Fonts\arialbi.ttf"

# --------------------------------------------------------------------------
# PDF helpers
# --------------------------------------------------------------------------
DOC_CSS = """
body { font-variant-ligatures: none; font-family: sans-serif; font-size: 13pt; line-height: 1.7; }
h1 { font-size: 22pt; margin-top: 4pt; margin-bottom: 8pt; }
h2 { font-size: 17pt; margin-top: 18pt; margin-bottom: 6pt; }
p { margin-top: 4pt; margin-bottom: 8pt; }
li { margin-bottom: 4pt; }
pre { font-family: monospace; font-size: 11pt; margin-left: 18pt; margin-top: 4pt; margin-bottom: 10pt; }
"""


def story_pdf(html, path, css=DOC_CSS, title="", footer="", pagesize=(595, 842), margin=56):
    """Flow HTML across pages with fitz.Story; return page count."""
    story = fitz.Story(html=html, user_css=css)
    writer = fitz.DocumentWriter(path)
    mediabox = fitz.Rect(0, 0, *pagesize)
    where = mediabox + (64, 60, -64, -72)
    while True:
        dev = writer.begin_page(mediabox)
        more, _ = story.place(where)
        story.draw(dev)
        writer.end_page()
        if not more:
            break
    writer.close()
    # footer / header pass
    doc = fitz.open(path)
    n = doc.page_count
    for i, page in enumerate(doc):
        if footer:
            page.insert_text((margin, pagesize[1] - 30), footer, fontsize=8, color=(0.4, 0.4, 0.4))
        page.insert_text((pagesize[0] - margin - 30, pagesize[1] - 30), f"{i + 1} / {n}",
                         fontsize=8, color=(0.4, 0.4, 0.4))
    doc.set_metadata({"title": title, "author": "Synthetic fixture"})
    doc.saveIncr()
    doc.close()
    return n


def slides_pdf(slides, path, title, footer):
    """slides: list of (title, [bullets-html]). Landscape 842x595, one per page."""
    css = """
    body { font-variant-ligatures: none; font-family: sans-serif; font-size: 17pt; line-height: 1.3; }
    h1 { font-size: 30pt; margin: 0 0 14pt 0; }
    ul { margin-top: 0; }
    li { margin-bottom: 8pt; }
    """
    W, H = 842, 595
    mediabox = fitz.Rect(0, 0, W, H)
    writer = fitz.DocumentWriter(path)
    for st, bullets in slides:
        html = f"<h1>{st}</h1><ul>" + "".join(f"<li>{b}</li>" for b in bullets) + "</ul>"
        story = fitz.Story(html=html, user_css=css)
        dev = writer.begin_page(mediabox)
        more, _ = story.place(fitz.Rect(60, 40, W - 60, H - 50))
        if more:
            raise RuntimeError(f"slide overflows: {st}")
        story.draw(dev)
        writer.end_page()
    writer.close()
    doc = fitz.open(path)
    n = doc.page_count
    for i, page in enumerate(doc):
        page.draw_rect(fitz.Rect(0, 0, W, 10), color=None, fill=(0.12, 0.25, 0.55), overlay=False)
        page.draw_rect(fitz.Rect(0, H - 28, W, H), color=None, fill=(0.93, 0.94, 0.97), overlay=False)
        page.insert_text((60, H - 10), footer, fontsize=9, color=(0.3, 0.3, 0.3))
        page.insert_text((W - 90, H - 10), f"Slide {i + 1}/{n}", fontsize=9, color=(0.3, 0.3, 0.3))
    doc.set_metadata({"title": title, "author": "Synthetic fixture"})
    doc.saveIncr()
    doc.close()
    return n


# --------------------------------------------------------------------------
# 1. Linear Algebra lecture notes
# --------------------------------------------------------------------------
LA_HTML = """
<h1>Linear Algebra - Lecture notes 1-4</h1>
<p><i>Course: Linear Algebra. Notation: capital letters are matrices, lower-case letters are vectors,
A<sup>T</sup> is the transpose, I is the identity matrix.</i></p>

<h2>1. Vectors</h2>
<p>A <b>vector</b> in R<sup>n</sup> is an ordered list of n real numbers. We write it as a column, for example
v = (3, 4). Vectors can be added componentwise and scaled by a real number, and these two operations obey the usual
rules of arithmetic. The <b>dot product</b> of u = (u<sub>1</sub>, ..., u<sub>n</sub>) and v = (v<sub>1</sub>, ..., v<sub>n</sub>)
is u&middot;v = u<sub>1</sub>v<sub>1</sub> + ... + u<sub>n</sub>v<sub>n</sub>, and the <b>length</b> (norm) of v is
||v|| = sqrt(v&middot;v). For v = (3, 4) we get ||v|| = sqrt(9 + 16) = 5.</p>
<p>A set of vectors is <b>linearly independent</b> if the only way to combine them to the zero vector is with all
coefficients equal to zero. The <b>span</b> of a set of vectors is the set of all their linear combinations. A
<b>basis</b> of R<sup>n</sup> is a linearly independent set that spans R<sup>n</sup>; every basis of R<sup>n</sup> has exactly n vectors.</p>

<h2>2. Matrices and matrix multiplication</h2>
<p>A <b>matrix</b> is a rectangular array of numbers with m rows and n columns; we say it is an m x n matrix. The entry in
row i and column j is written a<sub>ij</sub>. A matrix with the same number of rows and columns is called a
<b>square matrix</b>. The identity matrix I is the square matrix with ones on the diagonal and zeros elsewhere, and
satisfies AI = IA = A.</p>
<p><b>Matrix multiplication.</b> If A is m x n and B is n x p, the product AB is the m x p matrix whose entry in row i and
column j is the dot product of row i of A with column j of B. The number of columns of A must equal the number of rows
of B. Matrix multiplication is associative, A(BC) = (AB)C, and distributes over addition, but it is <i>not</i>
commutative in general. Example:</p>
<pre>A = [1 2]    B = [0 1]    AB = [1*0+2*1  1*1+2*0] = [2 1]
    [3 4]        [1 0]         [3*0+4*1  3*1+4*0]   [4 3]
BA = [3 4]
     [1 2]   (so AB is not equal to BA)</pre>
<p>The transpose A<sup>T</sup> swaps rows and columns, and (AB)<sup>T</sup> = B<sup>T</sup>A<sup>T</sup>. A square matrix A is
<b>invertible</b> if there is a matrix A<sup>-1</sup> with AA<sup>-1</sup> = A<sup>-1</sup>A = I.</p>

<h2>3. Linear transformations</h2>
<p>A function T from R<sup>n</sup> to R<sup>m</sup> is a <b>linear transformation</b> if T(u + v) = T(u) + T(v) and T(cu) = cT(u)
for all vectors u, v and scalars c. Every linear transformation from R<sup>n</sup> to R<sup>m</sup> has the form T(x) = Ax for a
unique m x n matrix A, whose j-th column is T applied to the j-th standard basis vector. Composition of linear
transformations corresponds to matrix multiplication: applying B first and then A is the same as multiplying by AB.</p>
<p>Examples in the plane: a rotation by 90 degrees counter-clockwise has matrix [0 -1; 1 0]; scaling the x-direction by 2
has matrix [2 0; 0 1]; projection onto the x-axis has matrix [1 0; 0 0]. The rotation matrix sends (1, 0) to (0, 1) and
(0, 1) to (-1, 0), which are exactly its columns.</p>

<h2>4. The determinant</h2>
<p>The <b>determinant</b> of a square matrix is a single number det(A) that measures how the linear transformation x
&rarr; Ax scales areas (n = 2) or volumes (n = 3), with a sign that records whether orientation is reversed. For a 2 x 2
matrix, det [a b; c d] = ad - bc. Key facts: det(AB) = det(A)det(B); det(A<sup>T</sup>) = det(A); and A is invertible if and only if
det(A) is not zero. For A = [2 1; 1 2] we have det(A) = 4 - 1 = 3, so the unit square is mapped to a parallelogram of area 3.</p>

<h2>5. Eigenvalues and eigenvectors</h2>
<p>Most vectors change direction when they are multiplied by a matrix. Some special vectors do not.</p>
<p>An <b>eigenvector</b> of a matrix A is a non-zero vector v such that Av = &lambda;v for some scalar &lambda;. The scalar
&lambda; is called the corresponding <b>eigenvalue</b> of A. In words: the transformation x &rarr; Ax only stretches (or flips)
an eigenvector; it does not turn it. The eigenvalue &lambda; is a root of the <b>characteristic polynomial</b>
det(A - &lambda;I) = 0, because Av = &lambda;v with v not zero means that A - &lambda;I is not invertible. Two useful checks: the sum of
the eigenvalues equals the <b>trace</b> of A (the sum of the diagonal entries) and their product equals det(A).</p>
<p><b>Worked example.</b> Let A = [4 1; 2 3]. Then det(A - &lambda;I) = (4 - &lambda;)(3 - &lambda;) - 2 = &lambda;<sup>2</sup> - 7&lambda; + 10 = (&lambda; - 5)(&lambda; - 2),
so the eigenvalues are &lambda;<sub>1</sub> = 5 and &lambda;<sub>2</sub> = 2 (check: trace 7, determinant 10). For &lambda; = 5 we solve (A - 5I)v = 0, that is
[-1 1; 2 -2]v = 0, which gives v<sub>1</sub> = (1, 1). For &lambda; = 2 we solve [2 1; 2 1]v = 0, giving v<sub>2</sub> = (1, -2). Direct check:
A(1, 1) = (5, 5) = 5(1, 1) and A(1, -2) = (2, -4) = 2(1, -2).</p>
<p>A real matrix need not have real eigenvalues. The rotation matrix [0 -1; 1 0] has characteristic polynomial
&lambda;<sup>2</sup> + 1, so its eigenvalues are &plusmn;i: no real vector keeps its direction under a 90 degree rotation. Eigenvalues can also be
repeated, and a triangular matrix has its diagonal entries as eigenvalues.</p>

<h2>6. Diagonalization</h2>
<p>A square matrix A is <b>diagonalizable</b> if there is an invertible matrix P and a diagonal matrix D with
A = PDP<sup>-1</sup>. The columns of P are then eigenvectors of A and the diagonal entries of D are the corresponding
eigenvalues. An n x n matrix is diagonalizable exactly when it has n linearly independent eigenvectors; in particular this
holds if it has n distinct eigenvalues. Diagonalization is the same as choosing a basis of eigenvectors, in which the
transformation acts as a plain scaling along each coordinate axis.</p>
<p>For the matrix above, P = [1 1; 1 -2] and D = diag(5, 2) give A = PDP<sup>-1</sup>. The payoff is that powers become easy:
A<sup>k</sup> = PD<sup>k</sup>P<sup>-1</sup>, and D<sup>k</sup> = diag(5<sup>k</sup>, 2<sup>k</sup>) is computed entry by entry. This is how one solves linear
recurrences and, later, linear differential equations: the long-term behaviour is governed by the largest eigenvalue
(for iteration) or by the sign of the real parts of the eigenvalues (for differential equations).</p>

<h2>7. Symmetric matrices and orthogonality</h2>
<p>Two vectors are <b>orthogonal</b> if their dot product is zero. For example u = (1, 2, 2) and v = (2, 1, -2) satisfy
u&middot;v = 2 + 2 - 4 = 0. A set of vectors is <b>orthonormal</b> if the vectors are pairwise orthogonal and each has length 1. A
square matrix Q whose columns are orthonormal is an <b>orthogonal matrix</b>: Q<sup>T</sup>Q = I, so Q<sup>-1</sup> = Q<sup>T</sup>, and multiplication
by Q preserves lengths and angles.</p>
<p>A square matrix S is a <b>symmetric matrix</b> if S<sup>T</sup> = S. The <b>spectral theorem</b> states that a real symmetric matrix has only
real eigenvalues, that eigenvectors belonging to different eigenvalues are orthogonal, and that S can always be
diagonalized by an orthogonal matrix: S = QDQ<sup>T</sup>. Example: S = [2 1; 1 2] has eigenvalues 3 and 1 with orthonormal eigenvectors
(1, 1)/sqrt(2) and (1, -1)/sqrt(2). Covariance matrices and the matrix A<sup>T</sup>A for any A are symmetric, which is why the spectral theorem
is so central in statistics and data analysis.</p>
<p>The <b>orthogonal projection</b> of b onto a non-zero vector a is p = ((a&middot;b)/(a&middot;a)) a. For b = (3, 0) and a = (1, 1) we get
p = (3/2)(1, 1) = (1.5, 1.5), and the error b - p = (1.5, -1.5) is orthogonal to a.</p>

<h2>8. Least squares</h2>
<p>When a system Ax = b has no solution (more equations than unknowns, with noisy data), we look for the vector x that makes
the residual b - Ax as short as possible. The <b>least squares</b> solution minimizes ||b - Ax||<sup>2</sup>. Geometrically, Ax must be the
orthogonal projection of b onto the column space of A, so the residual is orthogonal to every column of A, i.e.
A<sup>T</sup>(b - Ax) = 0. This gives the <b>normal equations</b></p>
<pre>A^T A x = A^T b,    so   x = (A^T A)^(-1) A^T b   when the columns of A are independent.</pre>
<p><b>Worked example.</b> Fit a line y = c + dt to the points (1, 1), (2, 2), (3, 2). With A = [1 1; 1 2; 1 3] and b = (1, 2, 2) we get
A<sup>T</sup>A = [3 6; 6 14] and A<sup>T</sup>b = (5, 11). The determinant of A<sup>T</sup>A is 42 - 36 = 6, so
x = (1/6)[14 -6; -6 3](5, 11) = (1/6)(4, 3) = (2/3, 1/2). The best-fit line is y = 2/3 + t/2. This is exactly linear regression; in the
machine learning course the same objective appears as the mean squared error.</p>

<h2>9. Singular value decomposition</h2>
<p>Every m x n matrix A, square or not, can be written as the <b>singular value decomposition</b> (SVD)
A = U&Sigma;V<sup>T</sup>, where U (m x m) and V (n x n) are orthogonal matrices and &Sigma; is an m x n matrix that is zero except for non-negative numbers
&sigma;<sub>1</sub> &ge; &sigma;<sub>2</sub> &ge; ... on its diagonal. These &sigma;<sub>i</sub> are the <b>singular values</b> of A. They are the square roots of the
eigenvalues of the symmetric matrix A<sup>T</sup>A, the columns of V are the corresponding orthonormal eigenvectors of A<sup>T</sup>A, and
the columns of U are the eigenvectors of AA<sup>T</sup>.</p>
<p>Example: A = [3 0; 4 5]. Then A<sup>T</sup>A = [25 20; 20 25] has eigenvalues 45 and 5 with eigenvectors (1, 1)/sqrt(2) and
(1, -1)/sqrt(2). The singular values are &sigma;<sub>1</sub> = sqrt(45) = 6.708 and &sigma;<sub>2</sub> = sqrt(5) = 2.236, and their product
6.708 &times; 2.236 = 15 equals |det(A)|, as it should. The SVD tells us that the transformation x &rarr; Ax rotates, stretches by &sigma;<sub>1</sub> and
&sigma;<sub>2</sub> along two perpendicular directions, and rotates again. Keeping only the k largest singular values gives the best rank-k
approximation of A, which is the basis of image compression and of dimensionality reduction. The SVD also solves least
squares problems stably, without forming A<sup>T</sup>A.</p>

<h2>Summary of lectures 1-4</h2>
<ul>
<li>Matrices represent linear transformations; matrix multiplication is composition.</li>
<li>Eigenvalues and eigenvectors expose the directions a matrix only stretches; diagonalization A = PDP<sup>-1</sup> uses them as a basis.</li>
<li>Symmetric matrices have real eigenvalues and orthogonal eigenvectors.</li>
<li>Least squares solves A<sup>T</sup>Ax = A<sup>T</sup>b; the SVD generalizes the eigenvalue decomposition to every matrix.</li>
</ul>
"""

# --------------------------------------------------------------------------
# 2. ML Lecture 5 slides (PDF)
# --------------------------------------------------------------------------
ML5 = [
    ("Machine Learning - Lecture 5: Learning as optimization", [
        "Today: how a model is <b>trained</b> by minimizing a number that measures how wrong it is",
        "Loss functions, <b>least squares regression</b>, <b>gradient descent</b>",
        "Why models <b>overfit</b> and how <b>regularization</b> helps",
        "Dimensionality reduction with <b>principal component analysis (PCA)</b>",
        "Prerequisites from Linear Algebra: matrix, <b>eigenvalue</b>, <b>eigenvector</b>, and from Statistics: <b>variance</b>, covariance matrix",
    ]),
    ("Loss function", [
        "A <b>loss function</b> L(y, y-hat) measures the cost of predicting y-hat when the true value is y",
        "Training = choose parameters w that minimize the average loss over the training set",
        "Regression: squared error or absolute error; classification: <b>cross-entropy loss</b>",
        "A good loss is differentiable almost everywhere, so we can compute a <b>gradient</b>",
        "The loss encodes what we care about: the choice is a modelling decision",
    ]),
    ("Mean squared error", [
        "<b>Mean squared error</b>: MSE(w) = (1/n) &Sigma;<sub>i</sub> (y<sub>i</sub> - w&middot;x<sub>i</sub>)<sup>2</sup> = (1/n) ||y - Xw||<sup>2</sup>",
        "Squaring penalizes large errors much more than small ones: sensitive to outliers",
        "Example: targets (1, 2, 2) and predictions (1.17, 1.67, 2.17) give MSE = (0.03 + 0.11 + 0.03)/3 = 0.056",
        "MSE is the squared Euclidean distance from Lecture 2 (norm of the residual vector), divided by n",
        "Under Gaussian noise, minimizing MSE is <b>maximum likelihood</b> (see Statistics, Week 2)",
    ]),
    ("Least squares regression", [
        "Model: y &asymp; Xw, with design matrix X (n x d) and weight vector w",
        "Minimizing ||y - Xw||<sup>2</sup> gives the <b>normal equations</b> X<sup>T</sup>X w = X<sup>T</sup>y (Linear Algebra, Lecture 4)",
        "Closed form: w = (X<sup>T</sup>X)<sup>-1</sup> X<sup>T</sup>y, valid when the columns of X are independent",
        "Example: points (1,1), (2,2), (3,2) give the line y = 2/3 + x/2",
        "Cost O(nd<sup>2</sup> + d<sup>3</sup>): fine for small d, too slow or unstable for huge d - then we iterate",
    ]),
    ("Gradient", [
        "The <b>gradient</b> &nabla;L(w) is the vector of partial derivatives of the loss with respect to each parameter",
        "It points in the direction of steepest <i>increase</i> of L; its negative is the direction of steepest decrease",
        "For MSE: &nabla;L(w) = -(2/n) X<sup>T</sup>(y - Xw)",
        "At a minimum of a smooth loss the gradient is the zero vector; setting it to zero gives the normal equations",
        "Check by hand: L(w) = (w - 3)<sup>2</sup> has gradient 2(w - 3), which is zero at w = 3",
    ]),
    ("Gradient descent", [
        "<b>Gradient descent</b> repeatedly steps against the gradient: w &larr; w - &eta; &nabla;L(w)",
        "Start from some w<sub>0</sub> (random or zero), stop when the gradient is small or the loss stops improving",
        "Example: L(w) = (w - 3)<sup>2</sup>, &eta; = 0.25, w<sub>0</sub> = 0: w = 0, 1.5, 2.25, 2.625, ... converging to 3",
        "Stochastic gradient descent uses a random mini-batch per step: cheaper, noisier, scales to huge data",
        "For convex losses such as MSE, gradient descent with a small enough step reaches the global minimum",
    ]),
    ("Learning rate", [
        "The <b>learning rate</b> &eta; sets the step size and is the most important hyperparameter",
        "Too small: slow convergence. Too large: the iterates overshoot, oscillate or diverge",
        "On L(w) = (w - 3)<sup>2</sup> the update is w &larr; w - 2&eta;(w - 3): it converges if 0 &lt; &eta; &lt; 1 and diverges for &eta; &gt; 1",
        "In practice: try values on a log scale (0.1, 0.03, 0.01, ...) and use a decaying schedule",
        "Plot the training loss against the step number: it should fall smoothly",
    ]),
    ("Overfitting", [
        "<b>Overfitting</b>: the model fits noise in the training set and generalizes poorly to new data",
        "Signature: training loss keeps falling while validation loss rises",
        "Causes: too many parameters for too little data, training for too long, noisy labels",
        "Example: a degree-9 polynomial through 10 noisy points has zero training error and wild predictions in between",
        "Remedies: more data, a simpler model, early stopping, cross-validation, and <b>regularization</b>",
    ]),
    ("Regularization", [
        "<b>Regularization</b> adds a penalty on the weights to the loss: L<sub>reg</sub>(w) = L(w) + &lambda; R(w)",
        "The strength &lambda; trades data fit against simplicity; choose it on a validation set",
        "It discourages large weights, so the model cannot twist itself to pass through every noisy point",
        "Bayesian view: a penalty corresponds to a prior distribution on the weights",
        "Regularized least squares still has a closed form: w = (X<sup>T</sup>X + &lambda;I)<sup>-1</sup> X<sup>T</sup>y",
    ]),
    ("L1 vs L2 regularization", [
        "<b>L2</b> (ridge): R(w) = &Sigma; w<sub>j</sub><sup>2</sup>. Shrinks all weights smoothly towards zero but rarely to exactly zero",
        "<b>L1</b> (lasso): R(w) = &Sigma; |w<sub>j</sub>|. Drives many weights to exactly zero: built-in feature selection",
        "Geometry: the L1 constraint region is a diamond with corners on the axes, so the optimum often sits at a corner",
        "L2 is differentiable everywhere (easy for gradient descent); L1 needs sub-gradients or proximal steps",
        "Contrast: L2 for many small useful effects, L1 for a few strong ones",
    ]),
    ("Cross-entropy loss", [
        "For classification the model outputs probabilities p; the <b>cross-entropy loss</b> is -&Sigma; y<sub>k</sub> log p<sub>k</sub>",
        "Binary case: L = -[y log p + (1 - y) log(1 - p)]. For y = 1 and p = 0.8: L = -log 0.8 = 0.223",
        "Confident wrong answers are punished heavily: y = 1, p = 0.01 gives L = 4.6",
        "Minimizing cross-entropy is maximum likelihood for the labels",
        "Next lecture: logistic regression and softmax, trained with gradient descent on this loss",
    ]),
    ("Variance and the covariance matrix", [
        "<b>Variance</b> measures spread: Var(x) = (1/n) &Sigma; (x<sub>i</sub> - mean)<sup>2</sup>",
        "For centered data X (n x d), the <b>covariance matrix</b> is C = (1/n) X<sup>T</sup>X, a symmetric d x d matrix",
        "Diagonal entries of C are the variances of each feature; off-diagonal entries are covariances",
        "Example: C = [2 1; 1 2] means both features have variance 2 and are positively correlated",
        "The variance of the data along a unit direction u is u<sup>T</sup>Cu",
    ]),
    ("Principal component analysis (PCA)", [
        "Goal: find the directions of largest <b>variance</b> and keep only those",
        "<b>PCA</b>: the principal components are the <b>eigenvectors</b> of the covariance matrix C; the <b>eigenvalues</b> are the variances along them",
        "Example: C = [2 1; 1 2] has eigenvalues 3 and 1, eigenvectors (1,1)/sqrt(2) and (1,-1)/sqrt(2)",
        "First component explains 3/(3 + 1) = 75% of the variance. C is symmetric, so the eigenvectors are orthogonal",
        "Recipe: center the data, compute C, take the top-k eigenvectors, project. Equivalent: SVD of the data matrix",
    ]),
]

# --------------------------------------------------------------------------
# 4. Reglerteknik (Swedish)
# --------------------------------------------------------------------------
RT_HTML = """
<h1>Reglerteknik - Föreläsning 3</h1>
<p><i>Tillståndsmodeller, stabilitet och återkoppling. Kursen Reglerteknik, institutionen för systemteknik.</i></p>

<h2>1. Tillståndsmodell (state-space model)</h2>
<p>Ett linjärt, tidsinvariant system kan beskrivas med en <b>tillståndsmodell</b> (state-space model). Modellen består av
en differentialekvation för tillståndsvektorn x(t) och en ekvation för utsignalen y(t):</p>
<pre>dx/dt = A x + B u
    y = C x + D u</pre>
<p>Här är x tillståndsvektorn med n komponenter, u är insignalen och y är utsignalen. Matrisen A (n x n) kallas
<b>systemmatrisen</b>, B är insignalsmatrisen, C är utsignalsmatrisen och D beskriver den direkta kopplingen från u till y,
som oftast är noll. En tillståndsmodell samlar alla n differentialekvationer av första ordningen i en enda matrisekvation.
Därför är begreppen <b>matris</b> och matrismultiplikation från kursen Linjär algebra helt centrala här.</p>
<p><b>Exempel (mekaniskt system).</b> En massa med fjäder och dämpare beskrivs av y'' + 3y' + 2y = u. Väljer vi tillstånden x<sub>1</sub> = y
och x<sub>2</sub> = y' får vi x<sub>1</sub>' = x<sub>2</sub> och x<sub>2</sub>' = -2x<sub>1</sub> - 3x<sub>2</sub> + u, vilket ger</p>
<pre>A = [ 0   1 ]    B = [ 0 ]    C = [ 1  0 ]    D = 0
    [-2  -3 ]        [ 1 ]</pre>

<h2>2. Egenvärden och stabilitet</h2>
<p>Utan insignal (u = 0) blir systemet dx/dt = Ax med lösningen x(t) = e<sup>At</sup> x(0). Här kommer linjär algebra in i bilden. Ett
<b>egenvärde</b> (eigenvalue) &lambda; till matrisen A och en tillhörande <b>egenvektor</b> (eigenvector) v uppfyller Av = &lambda;v. Startar
systemet i x(0) = v blir lösningen x(t) = e<sup>&lambda;t</sup> v: tillståndet ligger kvar på linjen genom v och växer eller avtar exponentiellt med
hastigheten &lambda;. Om A är diagonaliserbar, A = PDP<sup>-1</sup>, så är den allmänna lösningen en summa av sådana termer, en för varje
egenvärde, och e<sup>At</sup> = P e<sup>Dt</sup> P<sup>-1</sup>.</p>
<p>Egenvärdena avgör därmed systemets beteende. Vi har följande resultat om <b>stabilitet</b>:</p>
<ul>
<li>Systemet är <b>asymptotiskt stabilt</b> om alla egenvärden till A har negativ realdel. Då går x(t) mot noll för alla begynnelsevärden.</li>
<li>Systemet är <b>instabilt</b> om något egenvärde har positiv realdel. Då växer vissa lösningar obegränsat.</li>
<li>Ligger egenvärden på imaginära axeln (realdel noll) är systemet i gränsfallet, kallat marginellt stabilt.</li>
</ul>
<p>Komplexa egenvärden &lambda; = &sigma; &plusmn; j&omega; ger svängningar: realdelen &sigma; bestämmer om amplituden avtar eller växer och
imaginärdelen &omega; ger svängningens frekvens. I exemplet ovan är det karakteristiska polynomet det(sI - A) = s<sup>2</sup> + 3s + 2 =
(s + 1)(s + 2), så egenvärdena är -1 och -2. Båda har negativ realdel, alltså är systemet asymptotiskt stabilt. Kontroll: spåret
av A är -3 = (-1) + (-2) och determinanten är 2 = (-1)(-2).</p>
<p>Ett instabilt exempel är A = [0 1; 2 -1] med det(sI - A) = s<sup>2</sup> + s - 2 = (s + 2)(s - 1). Egenvärdet +1 ligger i högra halvplanet,
så systemet är instabilt. Observera att man kan avgöra stabilitet utan att lösa differentialekvationen: det räcker att beräkna
egenvärdena (eller använda Routh-Hurwitz kriterium på det karakteristiska polynomet).</p>

<h2>3. Överföringsfunktion och poler</h2>
<p>Laplastransformerar vi tillståndsmodellen med x(0) = 0 får vi sX = AX + BU och Y = CX + DU. Det ger
<b>överföringsfunktionen</b> (transfer function)</p>
<pre>G(s) = C (sI - A)^(-1) B + D</pre>
<p>För exemplet är (sI - A)<sup>-1</sup> = 1/(s<sup>2</sup> + 3s + 2) &middot; [s+3  1; -2  s], och med B och C enligt ovan blir
G(s) = 1/(s<sup>2</sup> + 3s + 2) = 1/((s + 1)(s + 2)). Nämnaren i G(s) är det karakteristiska polynomet. Nollställena till nämnaren
kallas <b>poler</b> (poles). Polerna är alltså egenvärdena till A (om modellen inte innehåller bortförkortade faktorer).
Systemet är asymptotiskt stabilt om och endast om alla poler ligger i det öppna vänstra halvplanet. Poler långt åt vänster ger
snabba, väl dämpade svar; poler nära imaginära axeln ger långsamma eller svagt dämpade svar.</p>
<p>Överföringsfunktionen ger också den <b>statiska förstärkningen</b> G(0), som är värdet som utsignalen går mot när insignalen är ett enhetssteg
(slutvärdessatsen, förutsatt att systemet är stabilt). I exemplet är G(0) = 1/2, så stegsvaret närmar sig 0,5 utan överswing. Är en pol
komplex, till exempel s = -0,25 &plusmn; j3,15, svänger stegsvaret kring slutvärdet med en tidskonstant på ungefär 1/0,25 = 4 sekunder.</p>

<h2>4. Återkoppling (feedback)</h2>
<p>Med <b>återkoppling</b> (feedback) använder vi mätningar av systemet för att bestämma insignalen. Vid tillståndsåterkoppling väljer
vi u = -Lx + r, där L är en radvektor och r är en referenssignal. Insättning ger det slutna systemet</p>
<pre>dx/dt = (A - B L) x + B r</pre>
<p>Systemmatrisen har alltså bytts från A till A - BL, och därmed har egenvärdena (polerna) flyttats. Genom att välja L kan vi
placera polerna, så kallad polplacering (pole placement), förutsatt att systemet är styrbart (controllable).</p>
<p><b>Exempel.</b> Med A och B från exemplet och L = [l<sub>1</sub> l<sub>2</sub>] är A - BL = [0 1; -2-l<sub>1</sub>  -3-l<sub>2</sub>], med karakteristiskt polynom
s<sup>2</sup> + (3 + l<sub>2</sub>)s + (2 + l<sub>1</sub>). Vi vill ha polerna -3 och -4, dvs. (s + 3)(s + 4) = s<sup>2</sup> + 7s + 12. Identifiering ger
l<sub>1</sub> = 10 och l<sub>2</sub> = 4, så L = [10 4].</p>
<p>Även vid återkoppling från utsignalen, u = r - y, med processen G(s) och regulatorn F(s), gäller att det slutna systemets
överföringsfunktion är G<sub>c</sub>(s) = FG/(1 + FG). Polerna är lösningarna till 1 + F(s)G(s) = 0. Återkoppling kan göra ett instabilt
system stabilt, men för hög förstärkning kan också göra ett stabilt system instabilt.</p>
<p><b>Exempel (för hög förstärkning).</b> Låt G(s) = 1/(s + 1)<sup>3</sup> och F(s) = K (proportionell regulator). Polerna i det slutna systemet
är rötterna till (s + 1)<sup>3</sup> + K = s<sup>3</sup> + 3s<sup>2</sup> + 3s + 1 + K = 0. Enligt Routh-Hurwitz kriterium för ett tredjegradspolynom
s<sup>3</sup> + a<sub>2</sub>s<sup>2</sup> + a<sub>1</sub>s + a<sub>0</sub> krävs a<sub>2</sub>a<sub>1</sub> &gt; a<sub>0</sub>, dvs. 3 &middot; 3 &gt; 1 + K, så systemet är stabilt endast för K &lt; 8. För K &gt; 8 har två
poler flyttat sig in i högra halvplanet och systemet är instabilt.</p>

<h2>5. Linjärisering</h2>
<p>De flesta verkliga system är olinjära: dx/dt = f(x, u). Kring en jämviktspunkt (x<sub>0</sub>, u<sub>0</sub>), där f(x<sub>0</sub>, u<sub>0</sub>) = 0, kan vi
<b>linjärisera</b> (linearize) med hjälp av Jacobianmatrisen: A = &part;f/&part;x och B = &part;f/&part;u utvärderade i jämviktspunkten. Avvikelsen
&Delta;x = x - x<sub>0</sub> följer då approximativt &Delta;x' = A&Delta;x + B&Delta;u. Det betyder att vi kan använda egenvärden för att dra slutsatser om det olinjära systemet nära
jämvikten.</p>
<p><b>Exempel (pendel).</b> Med x<sub>1</sub> = vinkeln och x<sub>2</sub> = vinkelhastigheten gäller x<sub>1</sub>' = x<sub>2</sub> och x<sub>2</sub>' = -10 sin(x<sub>1</sub>) - 0,5 x<sub>2</sub>.
I nedre jämviktsläget x = (0, 0) är sin(x<sub>1</sub>) &asymp; x<sub>1</sub> och
A = [0 1; -10 -0,5] med det(sI - A) = s<sup>2</sup> + 0,5s + 10, vars rötter är -0,25 &plusmn; j3,15. Realdelen är negativ, så pendeln är
asymptotiskt stabil med dämpade svängningar. I det övre läget x = (&pi;, 0) är cos(&pi;) = -1 och A = [0 1; 10 -0,5] med
s<sup>2</sup> + 0,5s - 10 = 0, vars rötter är ungefär 2,92 och -3,42. Ett egenvärde är positivt, så det övre läget är instabilt.</p>

<h2>6. Koppling till linjär algebra</h2>
<p>Nästan allt i den här föreläsningen är linjär algebra i ny förklädnad. Tillståndsmodellen använder <b>matriser</b> och matrismultiplikation;
lösningen e<sup>At</sup> beräknas via diagonalisering A = PDP<sup>-1</sup>; stabilitet avgörs av <b>egenvärden</b> (eigenvalues) och
egenvektorer (eigenvectors); och en symmetrisk matris har alltid reella egenvärden och ortogonala egenvektorer, vilket gör analysen enklare. Egenvärdena
beräknas ur det karakteristiska polynomet det(A - &lambda;I) = 0, precis som i kursen Linjär algebra. Tänk på att egenvärdena till en
reell systemmatris är antingen reella eller komplexa konjugerade par, så svängningar uppstår alltid parvis.</p>

<h2>Sammanfattning</h2>
<ul>
<li>Tillståndsmodellen dx/dt = Ax + Bu, y = Cx + Du; A är systemmatrisen.</li>
<li>Systemet är asymptotiskt stabilt om alla egenvärden till A har negativ realdel; polerna är egenvärdena till A.</li>
<li>Överföringsfunktionen G(s) = C(sI - A)<sup>-1</sup>B + D.</li>
<li>Återkoppling u = -Lx + r ersätter A med A - BL och flyttar egenvärdena.</li>
<li>Linjärisering ger en matris A vars egenvärden avgör stabiliteten lokalt. Se Linjär algebra, föreläsning 3, för egenvärden och egenvektorer.</li>
</ul>
"""

# --------------------------------------------------------------------------
# 3. ML Lecture 6 slides (PPTX)
# --------------------------------------------------------------------------
ML6 = [
    ("Machine Learning - Lecture 6: Logistic regression", [
        "Classification: predict a label from features, for example spam or not spam",
        "Logistic regression models the probability of class 1 with a linear score passed through a sigmoid",
        "Trained by gradient descent on the cross-entropy loss",
        "Extension to many classes with softmax",
    ]),
    ("The sigmoid function", [
        "sigmoid(z) = 1 / (1 + e^(-z)) maps any real number to the interval (0, 1)",
        "sigmoid(0) = 0.5, sigmoid(2) = 0.88, sigmoid(-2) = 0.12",
        "Model: p(y = 1 | x) = sigmoid(w . x + b), where w . x + b is the linear score",
        "Derivative: sigmoid'(z) = sigmoid(z) (1 - sigmoid(z)), which makes the gradient simple",
    ]),
    ("Decision boundary", [
        "Predict class 1 when p is at least 0.5, which happens exactly when w . x + b is at least 0",
        "The decision boundary is the hyperplane w . x + b = 0, a straight line in two dimensions",
        "Example: w = (1, 1), b = -3 gives the line x1 + x2 = 3; the point (2, 2) lies on the class 1 side",
        "Non-linear boundaries need feature maps such as x1 squared and x1 times x2, or a neural network",
    ]),
    ("Cross-entropy loss for logistic regression", [
        "For one example with label y in {0, 1} and predicted probability p: L = -[y log p + (1 - y) log(1 - p)]",
        "Average over the training set to obtain the loss to minimize; this is the negative log-likelihood",
        "Example: y = 1, p = 0.9 gives L = 0.105, while y = 1, p = 0.1 gives L = 2.30",
        "Unlike mean squared error, cross-entropy with a sigmoid gives a convex loss in w",
    ]),
    ("Gradient descent for logistic regression", [
        "The gradient of the average cross-entropy loss is (1/n) X^T (p - y), with p the vector of predictions",
        "Same form as for least squares regression: the error vector times the data matrix",
        "Update: w = w - eta * gradient, where eta is the learning rate",
        "Repeat until the loss stops decreasing; monitor validation loss to detect overfitting",
    ]),
    ("Softmax and multi-class classification", [
        "For K classes compute K scores z_k = w_k . x and set p_k = exp(z_k) / sum_j exp(z_j)",
        "Softmax outputs are positive and sum to 1; the largest score gets the largest probability",
        "Example: scores (2, 1, 0) give probabilities (0.67, 0.24, 0.09)",
        "Loss: multi-class cross-entropy -log p_c for the true class c; the gradient is p minus the one-hot label",
        "With K = 2, softmax reduces to the sigmoid",
    ]),
    ("Overfitting in classification", [
        "With many features, logistic regression can separate the training data perfectly and the weights grow without bound",
        "Training loss goes to zero but predictions become over-confident on new data",
        "Remedies: L2 regularization (add lambda times the squared norm of w to the loss), L1 regularization for sparse weights, early stopping",
        "Choose lambda by cross-validation; compare training and validation cross-entropy",
    ]),
]

# --------------------------------------------------------------------------
# 5. Statistics Week 2 notes (DOCX content)
# --------------------------------------------------------------------------
ST = [
    ("h1", "Statistics - Week 2 notes"),
    ("p", "Course: Statistics. These notes cover random variables and their moments, the normal distribution, and maximum likelihood estimation, "
          "and end with the link to least squares that is used in the Machine Learning course."),
    ("h2", "Random variable"),
    ("p", "A random variable is a function that assigns a number to each outcome of a random experiment. A discrete random variable takes "
          "countable values and is described by a probability mass function p(x) = P(X = x); a continuous random variable is described by a "
          "probability density function f(x), and probabilities are areas under f. Rolling a fair die gives a discrete random variable X with "
          "p(x) = 1/6 for x = 1, ..., 6. The cumulative distribution function F(x) = P(X <= x) works for both kinds."),
    ("h2", "Expected value"),
    ("p", "The expected value (or mean) of a discrete random variable is E[X] = sum of x p(x), and for a continuous one it is the integral of x f(x) dx. "
          "It is the long-run average of repeated observations. For the fair die, E[X] = (1 + 2 + 3 + 4 + 5 + 6)/6 = 3.5. Expectation is linear: "
          "E[aX + bY] = aE[X] + bE[Y] for any random variables X and Y, whether or not they are independent. This property makes many derivations in "
          "machine learning short."),
    ("h2", "Variance"),
    ("p", "The variance of X measures its spread around the mean: Var(X) = E[(X - E[X])^2] = E[X^2] - (E[X])^2. Its square root is the standard deviation. "
          "For the fair die, E[X^2] = 91/6 = 15.17, so Var(X) = 15.17 - 12.25 = 2.92. Two rules are used constantly: Var(aX + b) = a^2 Var(X), and for "
          "independent X and Y, Var(X + Y) = Var(X) + Var(Y). For a sample x_1, ..., x_n we estimate the variance with the sample variance "
          "s^2 = (1/(n - 1)) sum of (x_i - mean)^2, where dividing by n - 1 instead of n makes the estimator unbiased."),
    ("h2", "Covariance"),
    ("p", "The covariance of two random variables is Cov(X, Y) = E[(X - E[X])(Y - E[Y])]. It is positive when X and Y tend to be above their means together, "
          "negative when one tends to be above while the other is below, and zero when there is no linear relationship. Cov(X, X) = Var(X), and if X and Y "
          "are independent then Cov(X, Y) = 0 (the converse is false). Dividing by both standard deviations gives the correlation coefficient, which lies between -1 and 1."),
    ("p", "Example: take the paired sample x = (1, 2, 3, 4, 5) and y = (2, 4, 5, 4, 5). The means are 3 and 4. The deviations are (-2, -1, 0, 1, 2) for x "
          "and (-2, 0, 1, 0, 1) for y, so the sum of products is 4 + 0 + 0 + 0 + 2 = 6 and the sample covariance is 6/4 = 1.5. The sample variances "
          "are 10/4 = 2.5 for x and 6/4 = 1.5 for y."),
    ("h2", "Covariance matrix"),
    ("p", "For a random vector with d components, the covariance matrix is the d x d matrix Sigma whose entry (i, j) is Cov(X_i, X_j). The diagonal holds the "
          "variances and the matrix is symmetric and positive semi-definite. For the example above, Sigma = [2.5 1.5; 1.5 1.5]. Because Sigma is a symmetric matrix, "
          "linear algebra tells us that it has real non-negative eigenvalues and orthogonal eigenvectors. The eigenvectors point in the directions of "
          "uncorrelated variation, and the eigenvalues are the variances in those directions; this is the basis of principal component analysis. For this "
          "Sigma, the eigenvalues solve lambda^2 - 4 lambda + 1.5 = 0, giving lambda = 2 +/- sqrt(2.5), that is about 3.58 and 0.42."),
    ("h2", "Normal distribution"),
    ("p", "The normal (Gaussian) distribution N(mu, sigma^2) has density f(x) = (1 / sqrt(2 pi sigma^2)) exp(-(x - mu)^2 / (2 sigma^2)). Its mean is mu and its "
          "variance is sigma^2. About 68% of the probability lies within one standard deviation of the mean, 95% within two and 99.7% within three. "
          "Sums of independent normal variables are normal, and the central limit theorem explains why sums of many small independent effects look "
          "normal, which is why Gaussian noise is a standard modelling assumption. The multivariate normal N(mu, Sigma) is described by a mean vector and a covariance matrix."),
    ("h2", "Maximum likelihood"),
    ("p", "Suppose we observe independent data x_1, ..., x_n from a distribution with an unknown parameter theta. The likelihood is "
          "L(theta) = product of p(x_i | theta), the probability of the data seen as a function of theta. The maximum likelihood estimate (MLE) is "
          "the value of theta that maximizes L(theta). Because products are awkward, we maximize the log-likelihood, the sum of log p(x_i | theta), which has the same maximizer."),
    ("p", "Example: for data from N(mu, sigma^2) the log-likelihood is -(n/2) log(2 pi sigma^2) - (1 / (2 sigma^2)) sum of (x_i - mu)^2. Setting the derivative "
          "with respect to mu to zero gives the sample mean as the MLE of mu, and the MLE of sigma^2 is (1/n) sum of (x_i - mean)^2, which is slightly biased "
          "because it divides by n. For a Bernoulli variable with k successes in n trials, the MLE of the success probability is k/n. "
          "In classification, maximizing the likelihood of the labels is the same as minimizing the cross-entropy loss."),
    ("h2", "Least squares equals maximum likelihood under Gaussian noise"),
    ("p", "Consider the regression model y_i = w . x_i + e_i, where the noise terms e_i are independent and distributed as N(0, sigma^2). Then y_i given x_i is "
          "N(w . x_i, sigma^2), and the log-likelihood of the data is -(n/2) log(2 pi sigma^2) - (1 / (2 sigma^2)) sum of (y_i - w . x_i)^2. The first term does not depend on w, "
          "and the second is a negative constant times the sum of squared residuals. Maximizing the likelihood over w is therefore exactly the same as minimizing "
          "the sum of squared residuals. In other words, least squares is maximum likelihood under Gaussian noise, and the solution of the normal equations "
          "X^T X w = X^T y is the maximum likelihood estimate. This also explains why least squares is sensitive to outliers: the Gaussian assumes extreme noise is almost impossible."),
    ("p", "Adding a Gaussian prior on w turns the problem into maximum a posteriori estimation, which is the same as least squares with an L2 penalty (ridge regression). "
          "A Laplace prior leads in the same way to the L1 penalty. Both are used to fight overfitting in the Machine Learning course."),
    ("h2", "Worked check: estimating a regression line"),
    ("p", "Using the sample above, regress y on x with an intercept. The slope is Cov(x, y) / Var(x) = 1.5 / 2.5 = 0.6 and the intercept is mean(y) - slope * mean(x) = 4 - 0.6 * 3 = 2.2, "
          "so the fitted line is y = 2.2 + 0.6x. These are the same numbers the normal equations produce, and under Gaussian noise they are also the maximum likelihood estimates. "
          "The residuals are 2 - 2.8 = -0.8, 4 - 3.4 = 0.6, 5 - 4.0 = 1.0, 4 - 4.6 = -0.6 and 5 - 5.2 = -0.2, with sum of squares 0.64 + 0.36 + 1.00 + 0.36 + 0.04 = 2.4. "
          "The maximum likelihood estimate of the noise variance is 2.4 / 5 = 0.48, whereas the unbiased estimate divides by n - 2 = 3 and gives 0.8."),
    ("h2", "Summary"),
    ("p", "Expected value is linear; variance and covariance describe spread and co-variation; the covariance matrix collects them and is symmetric, so its "
          "eigenvalues and eigenvectors are well behaved; maximum likelihood chooses the parameters that make the data most probable; and under Gaussian noise it reduces to least squares."),
]

# --------------------------------------------------------------------------
# 6. Learner's markdown note
# --------------------------------------------------------------------------
MD = """# Eigenvalues, my way

Okay so I finally get eigenvalues, writing it down before I forget again. Linear Algebra lecture 3 made it click, then ML lecture 5 and Reglerteknik both used it, which is annoying because it means I actually have to understand it.

## The one-sentence version

An eigenvector of a matrix is a direction that the matrix only stretches. It doesn't rotate it. The eigenvalue is the stretch factor. So Av = lambda v, and that's it. If lambda is 2 the vector doubles, if lambda is -1 it flips, if lambda is 0.5 it shrinks.

My go-to example is A = [4 1; 2 3]. Eigenvalues 5 and 2, eigenvectors (1,1) and (1,-2). I checked it by hand: A times (1,1) is (5,5). Nice. Trace is 7 = 5 + 2 and determinant 10 = 5 * 2, so that's a free sanity check.

## Why it shows up in ML (PCA)

In the Machine Learning course, PCA is just: take the covariance matrix of the data, find its eigenvectors, and sort them by eigenvalue. The eigenvalue is the variance of the data along that eigenvector. Biggest eigenvalue = the direction with the most variance = first principal component. The covariance matrix is symmetric, which is why the eigenvectors are orthogonal and nothing weird happens (spectral theorem, I still need to reread that proof).

Example from the slides: covariance matrix [2 1; 1 2] has eigenvalues 3 and 1, so the first component keeps 75% of the variance.

Also: this is the same thing as the SVD of the data matrix. Singular values squared = eigenvalues of A^T A. Need to remember that for the exam.

## Why it shows up in Reglerteknik (stability)

Different world, same idea. A state-space model dx/dt = Ax has solutions that look like e^(lambda t) along the eigenvectors. So if every eigenvalue (egenvärde) of A has negative real part, everything decays to zero and the system is stable (stabilitet). If one eigenvalue has a positive real part, it blows up. The poles of the transfer function are the eigenvalues of A. Feedback just changes A into A - BL, i.e. moves the eigenvalues where you want them.

Small example from the lecture: A = [0 1; -2 -3] has eigenvalues -1 and -2, so it's stable.

## Things I still mix up

- Eigenvalue vs singular value (not the same unless the matrix is symmetric positive semi-definite)
- Diagonalizable vs symmetric (symmetric implies diagonalizable, not the other way around)
- Complex eigenvalues: rotation matrices have them, and in control they mean oscillation

## TODO

- Redo the least squares example and connect it to gradient descent in ML
- Ask in the exercise session why the covariance matrix is always positive semi-definite
- Make flashcards: eigenvalue, eigenvector, diagonalization, egenvärde, matris
"""


# --------------------------------------------------------------------------
# OOXML writers
# --------------------------------------------------------------------------
def w_zip(path, files):
    with zipfile.ZipFile(path, "w", zipfile.ZIP_DEFLATED) as z:
        # [Content_Types].xml first, as Office writes it
        z.writestr("[Content_Types].xml", files.pop("[Content_Types].xml"))
        for name, data in files.items():
            z.writestr(name, data)


XML_DECL = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
NS_A = "http://schemas.openxmlformats.org/drawingml/2006/main"
NS_R = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
NS_P = "http://schemas.openxmlformats.org/presentationml/2006/main"
REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
PKG_REL = "http://schemas.openxmlformats.org/package/2006/relationships"

THEME = XML_DECL + f"""<a:theme xmlns:a="{NS_A}" name="Fixture"><a:themeElements>
<a:clrScheme name="Fixture"><a:dk1><a:sysClr val="windowText" lastClr="000000"/></a:dk1><a:lt1><a:sysClr val="window" lastClr="FFFFFF"/></a:lt1>
<a:dk2><a:srgbClr val="1F2D5A"/></a:dk2><a:lt2><a:srgbClr val="EEF0F7"/></a:lt2>
<a:accent1><a:srgbClr val="1F4E9E"/></a:accent1><a:accent2><a:srgbClr val="D9822B"/></a:accent2><a:accent3><a:srgbClr val="4C9F70"/></a:accent3>
<a:accent4><a:srgbClr val="8E5BA8"/></a:accent4><a:accent5><a:srgbClr val="2A9DB5"/></a:accent5><a:accent6><a:srgbClr val="B5473A"/></a:accent6>
<a:hlink><a:srgbClr val="0563C1"/></a:hlink><a:folHlink><a:srgbClr val="954F72"/></a:folHlink></a:clrScheme>
<a:fontScheme name="Fixture"><a:majorFont><a:latin typeface="Calibri"/><a:ea typeface=""/><a:cs typeface=""/></a:majorFont>
<a:minorFont><a:latin typeface="Calibri"/><a:ea typeface=""/><a:cs typeface=""/></a:minorFont></a:fontScheme>
<a:fmtScheme name="Fixture">
<a:fillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:fillStyleLst>
<a:lnStyleLst><a:ln w="6350"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln><a:ln w="12700"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln><a:ln w="19050"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln></a:lnStyleLst>
<a:effectStyleLst><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle></a:effectStyleLst>
<a:bgFillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:bgFillStyleLst>
</a:fmtScheme></a:themeElements></a:theme>"""


def ph_sp(sid, name, ph, x, y, cx, cy, paras_xml, bodypr=""):
    return (f'<p:sp><p:nvSpPr><p:cNvPr id="{sid}" name="{name}"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr>'
            f'<p:nvPr>{ph}</p:nvPr></p:nvSpPr><p:spPr><a:xfrm><a:off x="{x}" y="{y}"/><a:ext cx="{cx}" cy="{cy}"/></a:xfrm></p:spPr>'
            f'<p:txBody><a:bodyPr>{bodypr}</a:bodyPr><a:lstStyle/>{paras_xml}</p:txBody></p:sp>')


def empty_sptree_head():
    return ('<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>'
            '<p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>')


def make_pptx(path, slides):
    n = len(slides)
    SW, SH = 9144000, 6858000
    files = {}
    ct = [f'<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>',
          '<Default Extension="xml" ContentType="application/xml"/>',
          '<Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/>',
          '<Override PartName="/ppt/slideMasters/slideMaster1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideMaster+xml"/>',
          '<Override PartName="/ppt/slideLayouts/slideLayout1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideLayout+xml"/>',
          '<Override PartName="/ppt/theme/theme1.xml" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/>',
          '<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>',
          '<Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/>']
    for i in range(1, n + 1):
        ct.append(f'<Override PartName="/ppt/slides/slide{i}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>')
    files["[Content_Types].xml"] = XML_DECL + f'<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">{"".join(ct)}</Types>'
    files["_rels/.rels"] = XML_DECL + (
        f'<Relationships xmlns="{PKG_REL}">'
        f'<Relationship Id="rId1" Type="{REL}/officeDocument" Target="ppt/presentation.xml"/>'
        '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>'
        f'<Relationship Id="rId3" Type="{REL}/extended-properties" Target="docProps/app.xml"/></Relationships>')
    files["docProps/core.xml"] = XML_DECL + (
        '<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" '
        'xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" '
        'xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><dc:title>ML - Lecture 6 slides</dc:title>'
        '<dc:creator>Synthetic fixture</dc:creator></cp:coreProperties>')
    files["docProps/app.xml"] = XML_DECL + (
        '<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties">'
        f'<Application>Microsoft Office PowerPoint</Application><Slides>{n}</Slides></Properties>')
    sld_ids = "".join(f'<p:sldId id="{256 + i}" r:id="rId{i + 2}"/>' for i in range(n))
    files["ppt/presentation.xml"] = XML_DECL + (
        f'<p:presentation xmlns:a="{NS_A}" xmlns:r="{NS_R}" xmlns:p="{NS_P}">'
        '<p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst>'
        f'<p:sldIdLst>{sld_ids}</p:sldIdLst><p:sldSz cx="{SW}" cy="{SH}" type="screen4x3"/><p:notesSz cx="6858000" cy="9144000"/>'
        '<p:defaultTextStyle><a:lvl1pPr><a:defRPr sz="1800"/></a:lvl1pPr></p:defaultTextStyle></p:presentation>')
    rels = [f'<Relationship Id="rId1" Type="{REL}/slideMaster" Target="slideMasters/slideMaster1.xml"/>',
            f'<Relationship Id="rId2" Type="{REL}/theme" Target="theme/theme1.xml"/>']
    for i in range(1, n + 1):
        rels.append(f'<Relationship Id="rId{i + 2}" Type="{REL}/slide" Target="slides/slide{i}.xml"/>')
    files["ppt/_rels/presentation.xml.rels"] = XML_DECL + f'<Relationships xmlns="{PKG_REL}">{"".join(rels)}</Relationships>'
    files["ppt/theme/theme1.xml"] = THEME

    title_ph_m = ph_sp(2, "Title Placeholder 1", '<p:ph type="title"/>', 457200, 274638, 8229600, 1143000,
                       '<a:p><a:r><a:rPr lang="en-US"/><a:t>Click to edit Master title style</a:t></a:r></a:p>')
    body_ph_m = ph_sp(3, "Text Placeholder 2", '<p:ph type="body" idx="1"/>', 457200, 1600200, 8229600, 4525963,
                      '<a:p><a:r><a:rPr lang="en-US"/><a:t>Click to edit Master text styles</a:t></a:r></a:p>')
    files["ppt/slideMasters/slideMaster1.xml"] = XML_DECL + (
        f'<p:sldMaster xmlns:a="{NS_A}" xmlns:r="{NS_R}" xmlns:p="{NS_P}"><p:cSld><p:bg><p:bgRef idx="1001"><a:schemeClr val="bg1"/></p:bgRef></p:bg>'
        f'<p:spTree>{empty_sptree_head()}{title_ph_m}{body_ph_m}</p:spTree></p:cSld>'
        '<p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/>'
        '<p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst>'
        '<p:txStyles><p:titleStyle><a:lvl1pPr algn="l"><a:defRPr sz="3200" b="1"><a:solidFill><a:schemeClr val="tx2"/></a:solidFill></a:defRPr></a:lvl1pPr></p:titleStyle>'
        '<p:bodyStyle><a:lvl1pPr marL="342900" indent="-342900"><a:buChar char="&#8226;"/><a:defRPr sz="2200"><a:solidFill><a:schemeClr val="tx1"/></a:solidFill></a:defRPr></a:lvl1pPr></p:bodyStyle>'
        '<p:otherStyle><a:lvl1pPr><a:defRPr sz="1800"/></a:lvl1pPr></p:otherStyle></p:txStyles></p:sldMaster>')
    files["ppt/slideMasters/_rels/slideMaster1.xml.rels"] = XML_DECL + (
        f'<Relationships xmlns="{PKG_REL}"><Relationship Id="rId1" Type="{REL}/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>'
        f'<Relationship Id="rId2" Type="{REL}/theme" Target="../theme/theme1.xml"/></Relationships>')
    title_ph_l = ph_sp(2, "Title 1", '<p:ph type="title"/>', 457200, 274638, 8229600, 1143000,
                       '<a:p><a:r><a:rPr lang="en-US"/><a:t>Click to edit Master title style</a:t></a:r></a:p>')
    body_ph_l = ph_sp(3, "Content Placeholder 2", '<p:ph idx="1"/>', 457200, 1600200, 8229600, 4525963,
                      '<a:p><a:pPr lvl="0"/><a:r><a:rPr lang="en-US"/><a:t>Click to edit Master text styles</a:t></a:r></a:p>')
    files["ppt/slideLayouts/slideLayout1.xml"] = XML_DECL + (
        f'<p:sldLayout xmlns:a="{NS_A}" xmlns:r="{NS_R}" xmlns:p="{NS_P}" type="obj" preserve="1"><p:cSld name="Title and Content">'
        f'<p:spTree>{empty_sptree_head()}{title_ph_l}{body_ph_l}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sldLayout>')
    files["ppt/slideLayouts/_rels/slideLayout1.xml.rels"] = XML_DECL + (
        f'<Relationships xmlns="{PKG_REL}"><Relationship Id="rId1" Type="{REL}/slideMaster" Target="../slideMasters/slideMaster1.xml"/></Relationships>')

    for i, (title, bullets) in enumerate(slides, 1):
        t = ('<a:p><a:r><a:rPr lang="en-US" dirty="0"/><a:t>' + escape(title) + '</a:t></a:r></a:p>')
        b = "".join(f'<a:p><a:r><a:rPr lang="en-US" sz="2200" dirty="0"/><a:t>{escape(x)}</a:t></a:r></a:p>' for x in bullets)
        sp_t = ph_sp(2, "Title 1", '<p:ph type="title"/>', 457200, 274638, 8229600, 1143000, t)
        sp_b = ph_sp(3, "Content Placeholder 2", '<p:ph idx="1"/>', 457200, 1600200, 8229600, 4525963, b,
                     bodypr="<a:normAutofit/>")
        files[f"ppt/slides/slide{i}.xml"] = XML_DECL + (
            f'<p:sld xmlns:a="{NS_A}" xmlns:r="{NS_R}" xmlns:p="{NS_P}"><p:cSld><p:spTree>{empty_sptree_head()}{sp_t}{sp_b}</p:spTree></p:cSld>'
            '<p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>')
        files[f"ppt/slides/_rels/slide{i}.xml.rels"] = XML_DECL + (
            f'<Relationships xmlns="{PKG_REL}"><Relationship Id="rId1" Type="{REL}/slideLayout" Target="../slideLayouts/slideLayout1.xml"/></Relationships>')
    w_zip(path, files)


def make_docx(path, blocks):
    NS_W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
    body = []
    for kind, text in blocks:
        style = {"h1": "Heading1", "h2": "Heading2"}.get(kind)
        ppr = f'<w:pPr><w:pStyle w:val="{style}"/></w:pPr>' if style else ""
        body.append(f'<w:p>{ppr}<w:r><w:t xml:space="preserve">{escape(text)}</w:t></w:r></w:p>')
    sect = '<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="708" w:footer="708" w:gutter="0"/></w:sectPr>'
    doc = XML_DECL + f'<w:document xmlns:w="{NS_W}"><w:body>{"".join(body)}{sect}</w:body></w:document>'
    styles = XML_DECL + f"""<w:styles xmlns:w="{NS_W}">
<w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:cs="Calibri"/><w:sz w:val="22"/><w:lang w:val="en-US"/></w:rPr></w:rPrDefault>
<w:pPrDefault><w:pPr><w:spacing w:after="120" w:line="276" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>
<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style>
<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/>
<w:pPr><w:keepNext/><w:spacing w:before="360" w:after="120"/><w:outlineLvl w:val="0"/></w:pPr><w:rPr><w:b/><w:sz w:val="36"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Heading2"><w:name w:val="heading 2"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/>
<w:pPr><w:keepNext/><w:spacing w:before="240" w:after="80"/><w:outlineLvl w:val="1"/></w:pPr><w:rPr><w:b/><w:sz w:val="28"/></w:rPr></w:style>
</w:styles>"""
    files = {
        "[Content_Types].xml": XML_DECL + '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
        '<Default Extension="xml" ContentType="application/xml"/>'
        '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>'
        '<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/></Types>',
        "_rels/.rels": XML_DECL + f'<Relationships xmlns="{PKG_REL}"><Relationship Id="rId1" Type="{REL}/officeDocument" Target="word/document.xml"/></Relationships>',
        "word/document.xml": doc,
        "word/_rels/document.xml.rels": XML_DECL + f'<Relationships xmlns="{PKG_REL}"><Relationship Id="rId1" Type="{REL}/styles" Target="styles.xml"/></Relationships>',
        "word/styles.xml": styles,
    }
    w_zip(path, files)


# --------------------------------------------------------------------------
# Swedish PDF: embed Arial so å/ä/ö are certain to work
# --------------------------------------------------------------------------
def swedish_pdf(path):
    # MuPDF's built-in Nimbus Sans covers Latin-1 (a, a, o) and gives a clean text layer
    # (embedding arial.ttf via @font-face made spaces extract as NBSP and hyphens as soft hyphens).
    css = DOC_CSS
    story = fitz.Story(html=RT_HTML, user_css=css)
    writer = fitz.DocumentWriter(path)
    mediabox = fitz.Rect(0, 0, 595, 842)
    where = mediabox + (64, 60, -64, -72)
    while True:
        dev = writer.begin_page(mediabox)
        more, _ = story.place(where)
        story.draw(dev)
        writer.end_page()
        if not more:
            break
    writer.close()
    doc = fitz.open(path)
    n = doc.page_count
    for i, page in enumerate(doc):
        page.insert_text((64, 812), "Reglerteknik - Föreläsning 3", fontname="helv", fontsize=8, color=(0.4, 0.4, 0.4))
        page.insert_text((595 - 64 - 30, 812), f"{i + 1} / {n}", fontname="helv", fontsize=8, color=(0.4, 0.4, 0.4))
    doc.set_metadata({"title": "Reglerteknik - Föreläsning 3", "author": "Synthetic fixture"})
    doc.saveIncr()
    doc.close()
    return n


def main():
    results = []
    p = os.path.join(OUT, "Linear Algebra - Lecture notes 1-4.pdf")
    results.append((p, story_pdf(LA_HTML, p, title="Linear Algebra - Lecture notes 1-4",
                                 footer="Linear Algebra - Lecture notes 1-4")))
    p = os.path.join(OUT, "ML - Lecture 5 slides.pdf")
    results.append((p, slides_pdf(ML5, p, "ML - Lecture 5 slides", "Machine Learning - Lecture 5")))
    p = os.path.join(OUT, "ML - Lecture 6 slides.pptx")
    make_pptx(p, ML6)
    results.append((p, len(ML6)))
    p = os.path.join(OUT, "Reglerteknik - Föreläsning 3.pdf")
    results.append((p, swedish_pdf(p)))
    p = os.path.join(OUT, "Statistics - Week 2 notes.docx")
    make_docx(p, ST)
    results.append((p, "docx"))
    p = os.path.join(OUT, "My notes - eigen stuff.md")
    with open(p, "w", encoding="utf-8", newline="\n") as fh:
        fh.write(MD)
    results.append((p, "md"))
    for p, n in results:
        print(f"{os.path.getsize(p):>8}  {n}  {os.path.basename(p)}")


if __name__ == "__main__":
    main()
