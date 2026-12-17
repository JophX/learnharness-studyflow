# Eigenvalues, my way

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
