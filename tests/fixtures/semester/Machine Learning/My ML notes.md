# My ML notes

Written between lectures. Not checked by anyone, so there are probably mistakes. I mostly try to see how this course connects to the others I am taking this term (statistics and Reglerteknik).

## Least squares: ML vs statistics regression

I think these are the same thing with different vocabulary. In ML2301 we minimize the **mean squared error** and get the **normal equations** X^T X w = X^T y. In the statistics course the same thing is called **ordinary least squares** (OLS) and the weights are the "regression coefficients". The numbers are identical; for my 4-point example in Lecture 1 I got w0 = 1.5 and w1 = 0.8 in both ways of computing it.

What differs, as far as I can tell:

- In statistics the focus is on **inference**: standard errors, confidence intervals for the coefficients and p-values. This needs a model assumption, noise that is Gaussian with constant variance.
- In ML the focus is **prediction** on new data, so we check the error on a **test set** instead of a confidence interval.
- If the noise is Gaussian, the OLS estimate is also the **maximum likelihood** estimate (see below). I am fairly sure this is right but I have not proved it myself yet.

## Maximum likelihood shows up in both

The statistics course derived the **maximum likelihood estimator** for the mean and variance of a normal distribution: the sample mean and the variance with 1/n. Lecture 4 does the same thing. Then Lecture 3 says that minimizing **cross-entropy** in logistic regression is the same as maximizing the likelihood. So one idea (choose the parameters that make the data most probable) covers:

- the sample mean (statistics),
- least squares with Gaussian noise (statistics and ML),
- logistic regression (ML).

Small thing I keep forgetting: the maximum likelihood variance divides by n, while the **unbiased** estimate divides by n - 1. For the data 2, 4, 4, 4, 5, 5, 7, 9 that is 32/8 = 4 versus 32/7 = 4.57. I think the difference matters little when n is large, but not for tiny data sets.

Also, **Bayes' theorem** is the same in both courses, but in ML it is used to build classifiers (naive Bayes) and in statistics to update beliefs about a parameter. The spam example gave P(spam | free) = 0.774, which I checked by hand.

## Eigenvalues: PCA vs stability in Reglerteknik

This one is nice. In **PCA** we take the eigenvalues of the covariance matrix and they tell us the variance in each eigenvector direction. A large eigenvalue means a lot of information in that direction. In Reglerteknik the eigenvalues of the system matrix A tell us about **stability**: for x' = Ax the system is stable if all eigenvalues have negative real part, and for the discrete system x(k+1) = A x(k) it is stable if all eigenvalues have magnitude less than 1.

The same linear algebra (symmetric matrix, eigenvectors, eigenvalues), but a different meaning:

- PCA: eigenvalue = variance along the direction, always real and non-negative because the covariance matrix is symmetric positive semidefinite.
- Control: eigenvalue = pole of the system, can be complex, sign and size decide stability.

I am not sure whether there is a deeper link than this. Maybe: the covariance matrix of a stable linear system driven by noise (the Lyapunov equation?). Ask in the exercise session.

## Gradient descent: it is a feedback system too?

Gradient descent is w(k+1) = w(k) - eta * grad L(w(k)). For a quadratic loss with Hessian H this becomes, in the error e = w - w*, e(k+1) = (I - eta*H) e(k). That looks exactly like a discrete-time system from Reglerteknik, and it is stable (converges) when all eigenvalues of I - eta*H have magnitude below 1, i.e. 0 < eta < 2/lambda_max. In the exercise with H = 14 I got eta < 2/14 = 0.143, so the learning rate is like a controller gain that must not be too high. High gain gives oscillation and then instability, just like feedback with too much gain. Neat.

The slow direction is the one with the smallest eigenvalue of H. I think this is why scaling the features helps, since it makes the eigenvalues more similar. Not 100 percent sure.

## TODO

- [ ] Re-do the normal equations example in Lecture 1 with numpy and check w0 = 1.5, w1 = 0.8.
- [ ] Prove that OLS equals maximum likelihood under Gaussian noise (look in Bishop, chapter 3).
- [ ] Find out why the lasso gives exact zeros and ridge does not (the geometry with the diamond and the circle).
- [ ] Check the 1/n vs 1/(n - 1) variance in the covariance matrix definition: Lecture 4 uses 1/(n - 1).
- [ ] Ask whether the vanishing gradient problem is also a stability problem in the Reglerteknik sense.
- [ ] Start Assignment 2 early; backpropagation by hand for the tiny network first.
- [ ] Make flashcards: precision, recall, F1, softmax, bias-variance.
