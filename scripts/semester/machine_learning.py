# -*- coding: utf-8 -*-
"""Fictional course material: ML2301 Machine Learning, Norrby Institute of Technology.

All content is original and written as test fixtures. DOCS is a list of dicts with
keys file, kind, title, content (see the generator for how each kind is rendered).
"""

# ---------------------------------------------------------------------------
# 1. Course PM (docx)
# ---------------------------------------------------------------------------
PM = [
    ("h1", "ML2301 Course PM - Machine Learning"),
    ("p", "Norrby Institute of Technology. Course code ML2301, 7.5 credits. Language of instruction: English. "
          "This course memorandum (course PM) describes the aims, the schedule of lectures, the examination and the "
          "literature. If this document and the course web page disagree, the course web page is the one to follow."),

    ("h2", "Aims"),
    ("p", "Machine learning is the study of algorithms that improve their performance on a task by using data instead of "
          "explicitly programmed rules. The course gives a first, mathematically grounded introduction to the field. "
          "It builds on linear algebra, multivariable calculus and a first course in probability and statistics."),
    ("p", "After the course the student should be able to: (1) formulate a prediction problem as supervised learning with "
          "features, labels and a loss function; (2) derive and implement linear regression, logistic regression and "
          "gradient descent; (3) explain overfitting, the bias-variance trade-off and regularization, and choose a model "
          "with cross-validation; (4) use probabilistic models such as naive Bayes, maximum likelihood estimation and "
          "principal component analysis; (5) train a small neural network with backpropagation; and (6) evaluate a "
          "classifier with a confusion matrix, precision and recall, and report the result honestly."),

    ("h2", "Prerequisites"),
    ("p", "Linear algebra (matrices, eigenvalues and eigenvectors), calculus (partial derivatives, the chain rule) and "
          "basic statistics (expected value, variance, the normal distribution, Bayes' theorem). Programming exercises "
          "use Python with NumPy and scikit-learn. A short Python refresher is posted during the first week."),

    ("h2", "Lectures and topics"),
    ("p", "The course has eight lectures. Each lecture is two hours and is followed by a two-hour exercise session."),
    ("p", "Lecture 1: Supervised learning and linear regression. Features and labels, training and test sets, least squares, "
          "the normal equations and mean squared error."),
    ("p", "Lecture 2: Gradient descent and regularization. Learning rate, stochastic gradient descent, overfitting, the "
          "bias-variance trade-off, ridge and lasso regularization and cross-validation."),
    ("p", "Lecture 3: Classification and logistic regression. The sigmoid function, cross-entropy loss, decision boundaries, "
          "softmax, the confusion matrix, precision and recall."),
    ("p", "Lecture 4: Probabilistic models. Bayes' theorem, naive Bayes, the Gaussian distribution, maximum likelihood "
          "estimation, the covariance matrix and principal component analysis."),
    ("p", "Lecture 5: Neural networks. Neurons, activation functions, the multilayer perceptron, the forward pass, "
          "backpropagation and vanishing gradients."),
    ("p", "Lecture 6: Decision trees and ensembles. Splitting criteria, bagging, random forests and boosting."),
    ("p", "Lecture 7: Unsupervised learning. K-means clustering, the EM algorithm for Gaussian mixtures and a second look "
          "at dimensionality reduction."),
    ("p", "Lecture 8: Practical machine learning. Data leakage, model selection, distribution shift, fairness and how to "
          "write up an experiment. The lecture also prepares the project presentations."),

    ("h2", "Hand-in assignments"),
    ("p", "There are two hand-in assignments. Both are graded pass or fail and both must be passed to be eligible for the "
          "final grade. They are solved individually, although discussing ideas with others is encouraged. Code and "
          "written answers are submitted as one PDF report together with the Python files."),
    ("p", "Assignment 1: Linear and logistic regression. The student implements least squares through the normal "
          "equations and through gradient descent, adds ridge regularization, and then implements logistic regression "
          "for a binary classification data set. The assignment is released after Lecture 2 and is due at the middle of "
          "the course, at the end of week 4."),
    ("p", "Assignment 2: A small neural network. The student implements a multilayer perceptron with one hidden layer in "
          "NumPy, including backpropagation, and trains it on a handwritten digit data set. The result is compared with "
          "logistic regression from Assignment 1. The assignment is released after Lecture 5 and is due at the end of "
          "week 7."),
    ("p", "A failed assignment may be resubmitted twice. Late submissions are accepted until the resubmission deadline "
          "published on the course web page."),

    ("h2", "Project"),
    ("p", "In weeks 6 to 8 the students work in groups of two or three on a small project. The group chooses a public "
          "data set, defines a prediction task, compares at least two methods from the course, and reports the result "
          "with an appropriate evaluation. The project is presented in a short oral session and in a report of at most six "
          "pages. The project is graded pass or fail and is a required part of the course."),

    ("h2", "Assessment"),
    ("p", "The final grade is determined by the written exam, which is held in the exam period after the last lecture. The "
          "exam is five hours long, uses a closed-book format and allows a calculator and a one-page handwritten "
          "summary. The exam contains six problems and gives up to 50 points: 20 points are needed for grade 3, 30 for "
          "grade 4 and 40 for grade 5. The two assignments and the project are graded pass or fail, and all three must be "
          "passed before the exam grade is registered."),
    ("p", "Examples of what the exam may contain: deriving the least squares solution for a small data set, computing "
          "a few steps of gradient descent, applying Bayes' theorem, reading a confusion matrix and computing one backpropagation step "
          "by hand."),

    ("h2", "Literature"),
    ("p", "The main text is C. M. Bishop, Pattern Recognition and Machine Learning, Springer, 2006. For a gentler "
          "introduction to many of the same methods, see G. James, D. Witten, T. Hastie and R. Tibshirani, An Introduction "
          "to Statistical Learning, Springer. Further reading on regularization, trees and ensembles is T. Hastie, "
          "R. Tibshirani and J. Friedman, The Elements of Statistical Learning, Springer, 2nd edition. For neural networks "
          "see I. Goodfellow, Y. Bengio and A. Courville, Deep Learning, MIT Press, 2016. Lecture slides and the "
          "exercise sheets are posted on the course web page."),

    ("h2", "Contact and course evaluation"),
    ("p", "The examiner and lecturer is the course responsible teacher at the Department of Computer Science. Questions "
          "about the course content should be posted in the discussion forum so that everybody can see the answer. At the "
          "end of the course an anonymous evaluation is conducted, and the results are summarized on the course web "
          "page together with the changes planned for the next year."),
]

# ---------------------------------------------------------------------------
# 2. Lecture 1 (pptx)
# ---------------------------------------------------------------------------
L1 = [
    ("Machine learning and supervised learning", [
        "Machine learning is the study of algorithms that learn a task from data instead of from hand-written rules.",
        "Supervised learning is learning from examples that come with the correct answer.",
        "In unsupervised learning there is no answer given; we look for structure in the data itself.",
        "Today: the simplest supervised model, linear regression.",
    ]),
    ("Features and labels", [
        "A feature is a measured input variable, for example the floor area of an apartment.",
        "A label (or target) is the quantity we want to predict, for example the sale price.",
        "One example is a pair (x, y) where x is a feature vector and y is its label.",
        "Regression means the label is a number; classification means the label is a category.",
    ]),
    ("Training set and test set", [
        "The training set is the data used to fit the model's parameters.",
        "The test set is held-out data used only once, to estimate performance on new examples.",
        "Typical split: 70-80 percent training and 20-30 percent test, chosen at random.",
        "Never tune the model on the test set; it then stops being an honest estimate.",
    ]),
    ("The linear regression model", [
        "The model predicts y_hat = w0 + w1*x1 + ... + wd*xd, a weighted sum of the features.",
        "w0 is the intercept (bias); w1, ..., wd are the weights. Together they are the parameters.",
        "Add a constant feature x0 = 1 to write y_hat = w^T x as one inner product.",
        "Linear means linear in the parameters w, not necessarily in the raw input.",
    ]),
    ("Least squares and mean squared error", [
        "The residual of example i is r_i = y_i - y_hat_i, the prediction error.",
        "The mean squared error is MSE(w) = (1/n) * sum_i (y_i - w^T x_i)^2.",
        "Least squares chooses the w that makes the MSE as small as possible.",
        "Squaring makes the loss smooth and convex, so there is a single global minimum.",
    ]),
    ("The normal equations", [
        "Collect the examples in a design matrix X (n rows, one per example) and a label vector y.",
        "Setting the gradient of ||y - Xw||^2 to zero gives the normal equations: X^T X w = X^T y.",
        "If X^T X is invertible, the solution is w = (X^T X)^(-1) X^T y.",
        "X^T X is invertible when the columns of X are linearly independent.",
    ]),
    ("Worked example: four data points", [
        "Data (x, y): (1, 2), (2, 3), (3, 5), (4, 4). Then n = 4, sum x = 10, sum x^2 = 30, sum y = 14, sum xy = 39.",
        "Normal equations: 4*w0 + 10*w1 = 14 and 10*w0 + 30*w1 = 39. Determinant 4*30 - 10*10 = 20.",
        "Solution: w0 = (14*30 - 10*39)/20 = 1.5 and w1 = (4*39 - 10*14)/20 = 0.8.",
        "Fitted line y_hat = 1.5 + 0.8x gives 2.3, 3.1, 3.9, 4.7 for x = 1, 2, 3, 4.",
        "Residuals -0.3, -0.1, 1.1, -0.7; sum of squares 1.80, so MSE = 1.80/4 = 0.45.",
    ]),
    ("Checking the solution", [
        "With an intercept the residuals sum to zero: -0.3 - 0.1 + 1.1 - 0.7 = 0.",
        "The residuals are also orthogonal to every feature column: sum of x_i*r_i = -0.3 - 0.2 + 3.3 - 2.8 = 0.",
        "Slope equals Sxy/Sxx = 4.0/5.0 = 0.8, where Sxy and Sxx are sums of centered products.",
        "The fitted line always passes through the mean point (2.5, 3.5).",
    ]),
    ("Summary", [
        "Supervised learning fits a function from features to labels using labeled examples.",
        "Linear regression with least squares has a closed-form solution, the normal equations.",
        "Judge the model on a test set, not on the training error.",
        "Next lecture: when the closed form is too expensive, use gradient descent; and how to avoid overfitting.",
    ]),
]

# ---------------------------------------------------------------------------
# 3. Lecture 2 (pptx)
# ---------------------------------------------------------------------------
L2 = [
    ("Why gradient descent?", [
        "The normal equations need X^T X inverted: about d^3 operations for d features.",
        "Most models, for example neural networks, have no closed-form solution at all.",
        "Gradient descent is an iterative method that minimizes a loss by repeatedly stepping downhill.",
        "It is the workhorse of modern machine learning.",
    ]),
    ("The gradient descent update", [
        "The gradient of L(w) is the vector of partial derivatives; it points in the direction of steepest increase.",
        "Update rule: w_new = w - eta * grad L(w), where eta > 0 is the learning rate.",
        "For MSE the gradient is grad L(w) = -(2/n) X^T (y - Xw).",
        "Repeat until the gradient is close to zero or the loss stops decreasing.",
    ]),
    ("Learning rate: a numeric example", [
        "Take L(w) = (w - 3)^2, so grad L = 2(w - 3). Start at w = 0 with eta = 0.1.",
        "Step 1: w = 0 - 0.1 * (-6) = 0.6. Step 2: w = 0.6 - 0.1 * (-4.8) = 1.08.",
        "In general the error shrinks by the factor 1 - 2*eta = 0.8 each step, so w_k = 3 - 3*0.8^k.",
        "With eta = 1.0 the iterate jumps 0, 6, 0, 6 and never converges; with eta > 1 it diverges.",
        "Too small a learning rate is slow, too large is unstable.",
    ]),
    ("Stochastic gradient descent", [
        "Full-batch gradient descent uses all n examples for every step, which is costly for large n.",
        "Stochastic gradient descent (SGD) estimates the gradient from one example or a small mini-batch.",
        "The estimate is noisy but unbiased: its expected value is the true gradient.",
        "With n = 1600 and mini-batches of 32, one epoch (a pass over the data) is 50 updates.",
    ]),
    ("Overfitting", [
        "Overfitting is when a model fits the noise in the training data and generalizes poorly.",
        "Symptom: the training error keeps falling while the validation error rises.",
        "Underfitting is the opposite: the model is too simple to capture the pattern.",
        "Flexible models (high-degree polynomials, many features) overfit more easily.",
    ]),
    ("The bias-variance trade-off", [
        "For squared loss the expected test error is bias^2 + variance + irreducible noise.",
        "Bias is the error from wrong assumptions; a too simple model has high bias.",
        "Variance is how much the fitted model changes between different training sets.",
        "Increasing model flexibility lowers bias but raises variance; we look for the best balance.",
    ]),
    ("Ridge and lasso regularization", [
        "Regularization adds a penalty on large weights to the loss, which reduces variance.",
        "Ridge (L2): minimize sum (y - w^T x)^2 + lambda * sum w_j^2. Solution w = (X^T X + lambda I)^(-1) X^T y.",
        "Lasso (L1): minimize sum (y - w^T x)^2 + lambda * sum |w_j|. It sets some weights exactly to zero.",
        "One feature, x = (1, 2), y = (2, 4): w = 10/(5 + lambda), so lambda = 0 gives 2 and lambda = 5 gives 1.",
        "The intercept is normally not penalized, and features should be standardized first.",
    ]),
    ("Cross-validation", [
        "Cross-validation estimates generalization error without spending the test set.",
        "In k-fold cross-validation the training data is split into k equal folds.",
        "Train on k-1 folds, validate on the remaining one, repeat k times, and average the k errors.",
        "With n = 100 and k = 5, each model trains on 80 examples and validates on 20.",
        "Use it to choose hyperparameters such as lambda; finally evaluate once on the test set.",
    ]),
    ("Summary", [
        "Gradient descent: w <- w - eta * grad L(w); the learning rate must be tuned.",
        "SGD trades exact gradients for cheap, noisy ones.",
        "Overfitting is controlled by regularization and detected by validation error.",
        "Next: classification with logistic regression.",
    ]),
]

# ---------------------------------------------------------------------------
# 4. Lecture 3 (slides_pdf)
# ---------------------------------------------------------------------------
L3 = [
    ("From regression to classification", [
        "Classification means predicting a discrete class label, for example spam or not spam.",
        "Binary classification has labels y in {0, 1}.",
        "A linear model w^T x can output any real number, which is not a probability.",
        "We need a function that squashes a real number into the interval (0, 1).",
    ]),
    ("Logistic regression and the sigmoid", [
        "The sigmoid (logistic) function is sigma(z) = 1 / (1 + e^(-z)).",
        "Logistic regression models P(y = 1 | x) = sigma(w^T x).",
        "Values: sigma(0) = 0.5, sigma(2) = 0.881, sigma(-2) = 0.119. Note sigma(-z) = 1 - sigma(z).",
        "Its derivative is sigma'(z) = sigma(z) * (1 - sigma(z)), at most 0.25.",
    ]),
    ("Decision boundary", [
        "Predict class 1 when P(y = 1 | x) > 0.5, which is equivalent to w^T x > 0.",
        "The decision boundary is the set of points where w^T x = 0: a line or hyperplane.",
        "Example: w = (1, 2) and b = -4 gives the boundary x1 + 2*x2 = 4.",
        "At (2, 2) we get z = 2 and probability 0.881; at (0, 0) z = -4 and probability 0.018.",
    ]),
    ("Cross-entropy loss", [
        "Binary cross-entropy for one example: L = -[y ln p + (1 - y) ln(1 - p)], where p = sigma(w^T x).",
        "If y = 1 and p = 0.8 the loss is -ln 0.8 = 0.223; if y = 0 and p = 0.8 it is -ln 0.2 = 1.609.",
        "Confident wrong predictions are punished heavily; the loss is convex in w.",
        "There is no closed-form minimizer; we use gradient descent.",
    ]),
    ("Cross-entropy and maximum likelihood", [
        "The likelihood of the labels is the product of p_i^(y_i) * (1 - p_i)^(1 - y_i) over all examples.",
        "Maximum likelihood chooses the parameters that make the observed labels most probable.",
        "Taking the negative logarithm turns the product into a sum: exactly the sum of cross-entropy losses.",
        "So minimizing cross-entropy is the same as maximizing the likelihood.",
        "The gradient is simple: sum over i of (p_i - y_i) * x_i.",
    ]),
    ("Multiclass classification and softmax", [
        "With K classes the model computes K scores z_1, ..., z_K.",
        "Softmax turns scores into probabilities: p_k = e^(z_k) / sum_j e^(z_j).",
        "Example: z = (2, 1, 0) gives e^z = (7.389, 2.718, 1) and p = (0.665, 0.245, 0.090).",
        "The probabilities are positive and sum to 1; with K = 2 softmax reduces to the sigmoid.",
    ]),
    ("The confusion matrix", [
        "The confusion matrix counts predictions against the true classes.",
        "TP: positives predicted positive. FP: negatives predicted positive.",
        "FN: positives predicted negative. TN: negatives predicted negative.",
        "Accuracy = (TP + TN) / (TP + FP + FN + TN) can mislead when classes are imbalanced.",
    ]),
    ("Precision and recall", [
        "Precision = TP / (TP + FP): of everything we flagged, the fraction that was really positive.",
        "Recall = TP / (TP + FN): of all real positives, the fraction we found.",
        "Example TP = 40, FP = 10, FN = 20, TN = 130: precision 0.80, recall 0.667, accuracy 0.85.",
        "The F1 score is the harmonic mean 2PR/(P + R) = 80/110 = 0.727.",
        "Raising the threshold above 0.5 typically raises precision and lowers recall.",
    ]),
    ("Summary", [
        "Logistic regression: sigmoid of a linear score, trained with cross-entropy.",
        "Cross-entropy minimization is maximum likelihood estimation.",
        "Softmax generalizes the sigmoid to K classes.",
        "Evaluate with a confusion matrix, precision and recall, not accuracy alone.",
    ]),
]

# ---------------------------------------------------------------------------
# 5. Lecture 4 (slides_pdf)
# ---------------------------------------------------------------------------
L4 = [
    ("Bayes' theorem", [
        "Bayes' theorem relates a conditional probability to its reverse: P(A | B) = P(B | A) P(A) / P(B).",
        "The prior P(A) is our belief before seeing the evidence B.",
        "The likelihood P(B | A) says how probable the evidence is if A is true.",
        "The posterior P(A | B) is the updated belief after seeing B.",
    ]),
    ("Generative classifiers", [
        "A generative classifier models P(x | class) and P(class), then applies Bayes' theorem.",
        "Predict the class with the largest posterior: argmax over c of P(x | c) P(c).",
        "The denominator P(x) is the same for all classes and can be ignored for the decision.",
        "Logistic regression is discriminative: it models P(class | x) directly.",
    ]),
    ("Naive Bayes", [
        "The naive Bayes classifier assumes the features are conditionally independent given the class.",
        "Then P(x1, ..., xd | c) = P(x1 | c) * ... * P(xd | c), so each factor is estimated separately.",
        "The assumption is rarely true, but the classifier is fast and often works well, for example on text.",
        "Zero counts are avoided by Laplace smoothing: (count + 1) / (total + 2) for a binary feature.",
    ]),
    ("Worked example: spam filter", [
        "Of 100 training emails, 30 are spam. The prior is P(spam) = 0.3 and P(ham) = 0.7.",
        "The word 'free' appears in 24 of 30 spam emails (0.8) and in 7 of 70 ham emails (0.1).",
        "For an email containing 'free': spam score 0.3*0.8 = 0.24, ham score 0.7*0.1 = 0.07.",
        "Posterior P(spam | free) = 0.24 / (0.24 + 0.07) = 0.774.",
        "Adding 'meeting' (0.1 in spam, 0.5 in ham): 0.024 vs 0.035, so P(spam) = 0.407; predict ham.",
    ]),
    ("The Gaussian distribution", [
        "The Gaussian (normal) N(mu, sigma^2) has density exp(-(x - mu)^2 / (2 sigma^2)) / (sigma sqrt(2 pi)).",
        "mu is the mean and sigma^2 is the variance; sigma is the standard deviation.",
        "About 68 percent of the probability lies within one sigma of the mean, 95 percent within two sigma.",
        "The sum of many small independent effects is approximately Gaussian (central limit theorem).",
    ]),
    ("Maximum likelihood for the Gaussian", [
        "Given x_1, ..., x_n, choose mu and sigma^2 that maximize the likelihood, or the log-likelihood.",
        "Setting the derivatives to zero gives mu_hat = (1/n) sum x_i, the sample mean.",
        "And sigma_hat^2 = (1/n) sum (x_i - mu_hat)^2, which divides by n.",
        "Example: data 2, 4, 4, 4, 5, 5, 7, 9 has mean 5, sum of squares 32, so sigma_hat^2 = 4 and sigma_hat = 2.",
        "The unbiased estimate divides by n - 1: 32/7 = 4.57.",
    ]),
    ("The covariance matrix", [
        "The covariance of two variables is Cov(X, Y) = E[(X - E X)(Y - E Y)].",
        "For a data matrix with centered columns, the covariance matrix is C = (1/(n - 1)) X^T X.",
        "The diagonal entries are the variances; the off-diagonal entries are the covariances.",
        "C is symmetric and positive semidefinite, so it has real, non-negative eigenvalues.",
    ]),
    ("PCA as eigendecomposition", [
        "Principal component analysis (PCA) finds orthogonal directions of maximal variance in the data.",
        "These directions are the eigenvectors of C, and each eigenvalue is the variance along its direction.",
        "Example: points (1,2), (2,1), (3,4), (4,3) give C = [[5/3, 1], [1, 5/3]].",
        "Eigenvalues 8/3 (direction (1,1)/sqrt 2) and 2/3 (direction (1,-1)/sqrt 2); PC 1 explains 80 percent.",
        "Projecting onto the top k eigenvectors reduces dimension while keeping the most variance.",
    ]),
    ("Summary", [
        "Bayes' theorem turns likelihoods and priors into posteriors; naive Bayes makes this cheap.",
        "Maximum likelihood estimates of a Gaussian: the sample mean and the 1/n variance.",
        "PCA is the eigendecomposition of the covariance matrix; eigenvalues are variances.",
        "Next: neural networks.",
    ]),
]

# ---------------------------------------------------------------------------
# 6. Lecture 5 (notes_pdf, HTML)
# ---------------------------------------------------------------------------
L5 = """
<h1>ML2301 Lecture 5 - Neural networks</h1>

<p>This lecture introduces neural networks, the model family behind most modern advances in machine learning. We build the model from a single neuron, combine neurons into layers, derive backpropagation as an application of the chain rule, and finish with a small numeric example and the problem of vanishing gradients.</p>

<h2>1. The artificial neuron</h2>

<p>An <b>artificial neuron</b> is a function that computes a weighted sum of its inputs, adds a bias and passes the result through a nonlinear function. For an input vector x = (x<sub>1</sub>, ..., x<sub>d</sub>) the neuron computes</p>
<p>z = w<sub>1</sub>x<sub>1</sub> + ... + w<sub>d</sub>x<sub>d</sub> + b, a = f(z).</p>
<p>The numbers w<sub>j</sub> are called <b>weights</b>, b is the <b>bias</b>, z is the <b>pre-activation</b> and a is the <b>activation</b> or output. The function f is the <b>activation function</b>. If f is the identity, the neuron is a linear regression model. If f is the sigmoid, the neuron is exactly a logistic regression model. A neuron is therefore nothing new, but combining many of them gives much more expressive models.</p>

<h2>2. Activation functions</h2>

<p>The <b>sigmoid</b> function is sigma(z) = 1 / (1 + e<sup>-z</sup>). It maps every real number to the interval (0, 1), and sigma(0) = 0.5. Its derivative is sigma'(z) = sigma(z)(1 - sigma(z)), which never exceeds 0.25.</p>
<p>The <b>rectified linear unit</b>, or <b>ReLU</b>, is ReLU(z) = max(0, z). It is zero for negative inputs and equal to z for positive inputs. Its derivative is 1 for z &gt; 0 and 0 for z &lt; 0. ReLU is cheap to compute and, as we shall see, it avoids the shrinking derivatives of the sigmoid. Other common choices are the hyperbolic tangent tanh, which maps to (-1, 1), and the softmax function in the output layer of a multiclass classifier.</p>
<p>The activation function must be nonlinear. If every layer were linear, the composition of the layers would again be a linear function, and the whole network would be no more powerful than a single linear model.</p>

<h2>3. The multilayer perceptron</h2>

<p>A <b>multilayer perceptron</b> (MLP) arranges neurons in layers. The first layer holds the input, the last layer produces the output, and the layers in between are called <b>hidden layers</b>. In a <b>fully connected</b> layer every neuron receives all outputs of the previous layer. With weight matrix W and bias vector b, a layer computes</p>
<p>a<sup>(l)</sup> = f(W<sup>(l)</sup> a<sup>(l-1)</sup> + b<sup>(l)</sup>), with a<sup>(0)</sup> = x.</p>
<p>The number of parameters is easy to count. A network for 28 x 28 pixel images has 784 inputs. With a hidden layer of 128 neurons and 10 outputs, the first layer has 784 * 128 weights and 128 biases, which is 100,480 parameters, and the second layer has 128 * 10 weights and 10 biases, which is 1,290 parameters. The total is 101,770 parameters.</p>
<ul>
<li>Universal approximation: a network with one sufficiently wide hidden layer and a nonlinear activation can approximate any continuous function on a bounded region arbitrarily well.</li>
<li>The theorem says that a good network exists, not that gradient descent will find it, nor how much data is needed.</li>
</ul>

<h2>4. The forward pass</h2>

<p>The <b>forward pass</b> is the computation of the network's output for a given input, layer by layer from input to output. The output is then compared with the label y using a loss function. For regression we use the squared error L = (1/2)(y_hat - y)<sup>2</sup>, and for classification the cross-entropy loss from Lecture 3. The goal of training is to find the weights and biases that make the average loss over the training set small.</p>

<h2>5. Backpropagation</h2>

<p>To minimize the loss with gradient descent we need the partial derivative of L with respect to every weight and bias. <b>Backpropagation</b> is the algorithm that computes all these derivatives efficiently. It is not a separate learning method: it is the chain rule of calculus, organized so that intermediate results are reused.</p>
<p>Consider a weight w in some layer. The weight affects the loss through the pre-activation z of its neuron, and so</p>
<p>dL/dw = (dL/dz) * (dz/dw).</p>
<p>The factor dz/dw is simply the input that the weight multiplies. The factor dL/dz is the <b>error signal</b> of the neuron. For a neuron in a hidden layer it is computed from the error signals of the layer after it: dL/dz = f'(z) * sum over the next layer of (weight * next error signal). The error signals are thus computed backwards, from the output to the input, which gives the algorithm its name. One backward pass costs about as much as one forward pass, which is why networks with millions of parameters can be trained.</p>
<p>The training loop is: (1) do a forward pass and store all activations; (2) do a backward pass and compute all gradients; (3) update every parameter with w = w - eta * dL/dw; and repeat over mini-batches, as in stochastic gradient descent.</p>

<h2>6. A tiny worked example</h2>

<p>Consider a network with one input, one hidden neuron with ReLU activation, and one linear output neuron:</p>
<p>z = w<sub>1</sub>x + b<sub>1</sub>, h = ReLU(z), y_hat = w<sub>2</sub>h + b<sub>2</sub>, L = (1/2)(y_hat - y)<sup>2</sup>.</p>
<p>Let x = 2, y = 1 and let the initial parameters be w<sub>1</sub> = 0.5, b<sub>1</sub> = 0.5, w<sub>2</sub> = 2 and b<sub>2</sub> = -1.</p>
<p><i>Forward pass.</i> z = 0.5 * 2 + 0.5 = 1.5, so h = ReLU(1.5) = 1.5. Then y_hat = 2 * 1.5 - 1 = 2, and L = (1/2)(2 - 1)<sup>2</sup> = 0.5.</p>
<p><i>Backward pass.</i> We apply the chain rule from the output.</p>
<ul>
<li>dL/dy_hat = y_hat - y = 1.</li>
<li>dL/dw<sub>2</sub> = (dL/dy_hat) * h = 1 * 1.5 = 1.5, and dL/db<sub>2</sub> = 1.</li>
<li>dL/dh = (dL/dy_hat) * w<sub>2</sub> = 1 * 2 = 2.</li>
<li>Since z = 1.5 &gt; 0, the ReLU derivative is 1, so dL/dz = 2 * 1 = 2.</li>
<li>dL/dw<sub>1</sub> = (dL/dz) * x = 2 * 2 = 4, and dL/db<sub>1</sub> = 2.</li>
</ul>
<p><i>Update</i> with learning rate eta = 0.05: w<sub>1</sub> = 0.5 - 0.05 * 4 = 0.3, b<sub>1</sub> = 0.5 - 0.05 * 2 = 0.4, w<sub>2</sub> = 2 - 0.05 * 1.5 = 1.925 and b<sub>2</sub> = -1 - 0.05 * 1 = -1.05.</p>
<p><i>Check.</i> The new forward pass gives z = 0.3 * 2 + 0.4 = 1.0, h = 1.0 and y_hat = 1.925 * 1.0 - 1.05 = 0.875. The loss is (1/2)(0.875 - 1)<sup>2</sup> = 0.0078125, down from 0.5. One step has moved the prediction from 2 to 0.875, close to the target 1. With a larger learning rate such as 0.1 the same step would overshoot (the prediction becomes -0.175), which is a reminder that the learning rate must be chosen with care.</p>

<h2>7. Vanishing gradients</h2>

<p>In a deep network the gradient for an early layer is a product of many factors, one for each layer it passes through on the way back. With sigmoid activations each factor contains sigma'(z), which is at most 0.25. In a network with 10 sigmoid layers the activation derivatives alone can shrink the gradient by a factor 0.25<sup>10</sup>, which is about 10<sup>-6</sup>. The early layers then learn extremely slowly, and this is called the <b>vanishing gradient</b> problem. The opposite effect, a product of factors larger than 1, makes the gradient grow without bound and is called the <b>exploding gradient</b> problem.</p>
<p>Common remedies are:</p>
<ul>
<li>Use ReLU or a related activation, whose derivative is exactly 1 for positive inputs.</li>
<li>Initialize the weights with a suitable scale, so that activations and gradients keep a similar size across the layers.</li>
<li>Normalize the activations between layers and add skip connections that give the gradient a short path to the early layers.</li>
<li>Clip the gradient norm to a maximum value to counter exploding gradients.</li>
</ul>
<p>ReLU has its own weakness: a neuron whose pre-activation is negative for all inputs has zero gradient and stops learning. Variants such as the leaky ReLU keep a small slope for negative inputs to avoid this.</p>

<h2>Summary</h2>

<ul>
<li>A neuron is a weighted sum followed by a nonlinear activation function.</li>
<li>A multilayer perceptron stacks fully connected layers; the forward pass computes the prediction.</li>
<li>Backpropagation is the chain rule applied backwards through the network, and gradient descent uses the result to update the weights.</li>
<li>Sigmoid activations cause vanishing gradients in deep networks; ReLU and good initialization reduce the problem.</li>
</ul>
"""

# ---------------------------------------------------------------------------
# 7. Exercise sheet 1 (docx)
# ---------------------------------------------------------------------------
EX1 = [
    ("h1", "ML2301 Exercise sheet 1"),
    ("p", "Covers Lectures 1 to 4. Solve the problems on your own before looking at the solutions. Calculators are allowed. "
          "Give numerical answers with at least three significant digits."),

    ("h2", "Problem 1: Least squares"),
    ("p", "A line y = w0 + w1*x is fitted to the data points (0, 1), (1, 3) and (2, 4) by least squares. "
          "(a) Write down and solve the normal equations. (b) Compute the residuals and the mean squared error."),
    ("p", "Solution: We have n = 3, sum x = 3, sum x^2 = 5, sum y = 8 and sum xy = 0*1 + 1*3 + 2*4 = 11. "
          "The normal equations are 3*w0 + 3*w1 = 8 and 3*w0 + 5*w1 = 11. Subtracting the first from the second gives "
          "2*w1 = 3, so w1 = 1.5. Then w0 = (8 - 3*1.5)/3 = 3.5/3 = 7/6, about 1.167. The fitted values are 7/6, 8/3 and 25/6, "
          "that is 1.167, 2.667 and 4.167. The residuals are 1 - 7/6 = -1/6, 3 - 8/3 = 1/3 and 4 - 25/6 = -1/6. They sum to zero, "
          "as they should when the model has an intercept. The sum of squared residuals is 1/36 + 1/9 + 1/36 = 6/36 = 1/6, "
          "so the MSE is (1/6)/3 = 1/18, about 0.0556."),

    ("h2", "Problem 2: Gradient descent"),
    ("p", "Consider the model y_hat = w*x (no intercept) and the loss L(w) = (1/2) * sum (w*x_i - y_i)^2 for the data "
          "(x, y) = (1, 2), (2, 3), (3, 7). (a) Compute the gradient of L. (b) Perform two steps of gradient descent from "
          "w = 0 with learning rate 0.01. (c) What is the optimal w, and for which learning rates does gradient descent "
          "converge?"),
    ("p", "Solution: The gradient is dL/dw = sum (w*x_i - y_i) * x_i = w * sum x_i^2 - sum x_i*y_i. Here sum x^2 = 1 + 4 + 9 = 14 "
          "and sum xy = 2 + 6 + 21 = 29, so dL/dw = 14w - 29. Step 1: the gradient at w = 0 is -29, so w = 0 - 0.01*(-29) = 0.29. "
          "Step 2: the gradient at 0.29 is 14*0.29 - 29 = 4.06 - 29 = -24.94, so w = 0.29 + 0.2494 = 0.5394. "
          "The optimum is where the gradient is zero: w = 29/14, about 2.071. Each step multiplies the distance to the optimum "
          "by (1 - 14*eta). Convergence requires |1 - 14*eta| < 1, that is 0 < eta < 2/14, about 0.143. "
          "For example, with eta = 0.2 the factor is -1.8: the first step goes from 0 to 5.8, the second to -4.64, and the "
          "iterates diverge."),

    ("h2", "Problem 3: Logistic regression probabilities"),
    ("p", "A logistic regression model estimates the probability of passing an exam from the number of hours studied x: "
          "P(pass | x) = sigma(-4 + 0.8x). (a) Find P(pass) for x = 5, x = 8 and x = 2. (b) Where is the decision boundary? "
          "(c) Compute the cross-entropy loss of the example x = 8 with the true label y = 1. (d) By what factor do the odds "
          "of passing change per extra hour?"),
    ("p", "Solution: (a) For x = 5, z = -4 + 4 = 0, so P = sigma(0) = 0.5. For x = 8, z = -4 + 6.4 = 2.4, and "
          "P = 1/(1 + e^(-2.4)) = 1/(1 + 0.0907) = 0.917. For x = 2, z = -2.4, and P = 1 - 0.917 = 0.083. "
          "(b) The boundary is where z = 0, that is -4 + 0.8x = 0, so x = 5 hours. (c) The loss is -ln(0.917) = 0.0869. "
          "(d) The log-odds are ln(P/(1 - P)) = z, so the odds equal e^z. One extra hour adds 0.8 to z, and the odds are "
          "multiplied by e^0.8 = 2.226."),

    ("h2", "Problem 4: Bayes' theorem"),
    ("p", "A disease affects 1 percent of a population. A test has sensitivity 95 percent (it is positive for 95 percent "
          "of the sick) and a false positive rate of 5 percent (it is positive for 5 percent of the healthy). A randomly "
          "chosen person tests positive. What is the probability that the person is sick?"),
    ("p", "Solution: Let D be the event that the person is sick and + a positive test. Then P(D) = 0.01, P(+ | D) = 0.95 and "
          "P(+ | not D) = 0.05. By the law of total probability P(+) = 0.95*0.01 + 0.05*0.99 = 0.0095 + 0.0495 = 0.059. "
          "Bayes' theorem gives P(D | +) = 0.0095 / 0.059 = 0.161. Only about 16 percent of the people who test positive "
          "are sick, because the prior probability of disease is so low that most positives are false positives."),

    ("h2", "Problem 5: Precision and recall"),
    ("p", "A spam filter is tested on 200 emails. It flags 50 emails as spam, and 30 of them really are spam. There are 40 "
          "spam emails in total. (a) Fill in the confusion matrix. (b) Compute accuracy, precision, recall and F1. "
          "(c) Which is worse for the user: a false positive or a false negative, and which measure does that favour?"),
    ("p", "Solution: (a) TP = 30 (flagged and spam), FP = 50 - 30 = 20, FN = 40 - 30 = 10 and TN = 200 - 30 - 20 - 10 = 140. "
          "(b) Accuracy = (30 + 140)/200 = 0.85. Precision = 30/50 = 0.60. Recall = 30/40 = 0.75. "
          "F1 = 2*0.60*0.75/(0.60 + 0.75) = 0.90/1.35 = 0.667. Note that accuracy looks good although 40 percent of the "
          "flagged emails are legitimate. (c) Losing an important email (a false positive) is usually worse than seeing a "
          "spam email (a false negative), so the user cares more about precision, and the filter should use a higher "
          "decision threshold than 0.5."),

    ("h2", "Problem 6: Overfitting"),
    ("p", "Polynomials of degree 1, 3 and 9 are fitted to 20 training points. The mean squared errors are: "
          "degree 1: training 4.1, validation 4.5; degree 3: training 1.2, validation 1.5; degree 9: training 0.0, "
          "validation 9.8. (a) Which model would you choose and why? (b) Describe the behavior of degrees 1 and 9 with the "
          "bias-variance trade-off. (c) Name two ways to reduce the overfitting of the degree 9 model. (d) With 5-fold "
          "cross-validation on 60 examples, how many examples are used for training and validation in each round?"),
    ("p", "Solution: (a) Degree 3, because it has the lowest validation error, 1.5. The training error always decreases "
          "with flexibility and is not a reliable guide. (b) Degree 1 underfits: the training error is itself large, which "
          "means high bias and low variance. Degree 9 overfits: it passes through the training points (training error 0) "
          "but the validation error is large, which means low bias and high variance; the fit would change a lot if we "
          "drew a different sample. (c) Add ridge or lasso regularization, collect more training data, or reduce the degree. "
          "Early stopping and fewer features also work. (d) With k = 5, each round uses 60/5 = 12 examples for validation and "
          "48 for training. Every example is used for validation exactly once."),
]

# ---------------------------------------------------------------------------
# 8. Student notes (md)
# ---------------------------------------------------------------------------
NOTES = """# My ML notes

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
"""

DOCS = [
    {"file": "ML2301 Course PM.docx", "kind": "docx",
     "title": "ML2301 Course PM", "content": PM},
    {"file": "ML2301 Lecture 1 - Supervised learning and linear regression.pptx", "kind": "pptx",
     "title": "ML2301 Lecture 1 - Supervised learning and linear regression", "content": L1},
    {"file": "ML2301 Lecture 2 - Gradient descent and regularization.pptx", "kind": "pptx",
     "title": "ML2301 Lecture 2 - Gradient descent and regularization", "content": L2},
    {"file": "ML2301 Lecture 3 - Classification and logistic regression.pdf", "kind": "slides_pdf",
     "title": "ML2301 Lecture 3 - Classification and logistic regression", "content": L3},
    {"file": "ML2301 Lecture 4 - Probabilistic models.pdf", "kind": "slides_pdf",
     "title": "ML2301 Lecture 4 - Probabilistic models", "content": L4},
    {"file": "ML2301 Lecture 5 - Neural networks.pdf", "kind": "notes_pdf",
     "title": "ML2301 Lecture 5 - Neural networks", "content": L5},
    {"file": "ML2301 Exercise sheet 1.docx", "kind": "docx",
     "title": "ML2301 Exercise sheet 1", "content": EX1},
    {"file": "My ML notes.md", "kind": "md",
     "title": "My ML notes", "content": NOTES},
]
