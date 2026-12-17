# -*- coding: utf-8 -*-
"""Fictional course material: MS1402 Probability and Statistics,
Norrby Institute of Technology. Test fixtures for a study app."""

PM = [
    ("h1", "MS1402 Probability and Statistics - Course PM"),
    ("p", "Norrby Institute of Technology. Course code MS1402, 7.5 credits. Language of instruction: English. "
          "Prerequisites: single-variable calculus and basic linear algebra."),
    ("h2", "Aims"),
    ("p", "Probability theory is the mathematical language for describing random phenomena. Statistics is the "
          "discipline of drawing conclusions from data that contain random variation. In this course you learn "
          "to build probability models, to compute with them, and to use observed data to estimate model "
          "parameters and to test claims about them."),
    ("p", "After the course you should be able to: (1) compute probabilities using the axioms, conditional "
          "probability, independence and Bayes' theorem; (2) work with discrete and continuous random "
          "variables and their expectation, variance and covariance; (3) recognise and use the binomial, "
          "Poisson, exponential and normal distributions; (4) state and apply the central limit theorem; "
          "(5) construct estimators, in particular maximum likelihood estimators, and judge them by bias and "
          "consistency; (6) compute and interpret confidence intervals; (7) carry out and interpret "
          "hypothesis tests and simple linear regression; (8) analyse a small data set with R or Python."),
    ("h2", "Lectures"),
    ("p", "There are ten lectures of two hours each. The topics are:"),
    ("p", "Lecture 1. Sample space, events, the axioms of probability, conditional probability, independence "
          "and Bayes' theorem."),
    ("p", "Lecture 2. Random variables, probability mass function, density function and cumulative "
          "distribution function."),
    ("p", "Lecture 3. Expectation, variance, standard deviation, covariance and correlation."),
    ("p", "Lecture 4. The binomial, Poisson and exponential distributions."),
    ("p", "Lecture 5. The normal distribution and the central limit theorem."),
    ("p", "Lecture 6. Point estimation: bias, consistency, the sample mean and the sample variance."),
    ("p", "Lecture 7. Maximum likelihood estimation."),
    ("p", "Lecture 8. Confidence intervals, the t-distribution."),
    ("p", "Lecture 9. Hypothesis testing: p-values, type I and type II errors, the t-test."),
    ("p", "Lecture 10. Simple linear regression, least squares and the coefficient of determination; "
          "outlook towards multivariate statistics and machine learning."),
    ("h2", "Exercise sessions"),
    ("p", "There is one exercise session every week. Ten exercise sets are published on the course page; the "
          "sets are not graded, but the exam problems are similar to them. A teaching assistant presents "
          "selected problems and you work on the rest in small groups. Full solutions to each set are "
          "published one week after the session. We recommend that you attempt every problem before looking "
          "at the solution."),
    ("h2", "Computer lab"),
    ("p", "The course contains one computer lab of four hours, held in week 6. You may use either R or "
          "Python (with NumPy, SciPy and matplotlib). In the lab you simulate random variables, verify the "
          "central limit theorem by simulation, compute maximum likelihood estimates numerically, build "
          "confidence intervals and fit a regression line to a real data set. The lab is reported in a short "
          "written report that you hand in as a group of two. The lab is graded pass or fail."),
    ("h2", "Assessment"),
    ("p", "The course is assessed by a written exam and the lab. The written exam lasts five hours and is held "
          "in the exam period. It contains eight problems worth 10 points each. Grades 3, 4 and 5 require "
          "40, 55 and 70 points out of 80, respectively. A formula sheet issued by the department is "
          "allowed in the exam, together with a non-programmable calculator. Statistical tables for the "
          "normal and t-distributions are attached to the exam paper. The lab must be passed before the "
          "final grade is registered."),
    ("h2", "Literature"),
    ("p", "The main textbook is a standard introduction to probability and statistics for engineers; the "
          "chapters that correspond to each lecture are listed on the course page. In addition, the "
          "department publishes lecture notes for the first three parts of the course (probability, "
          "distributions and estimation), and the slides for the lectures on testing and regression. "
          "Students who want a deeper treatment can read a calculus-based text on mathematical statistics."),
    ("h2", "Teachers and contact"),
    ("p", "The examiner is the course coordinator. Questions about the course content are best asked at the "
          "exercise sessions or in the discussion forum on the course page. Please contact the study "
          "counsellor about adjustments for disabilities."),
    ("h2", "Relation to other courses"),
    ("p", "The course gives the foundation for machine learning and data analysis. Least squares, maximum "
          "likelihood, the Gaussian distribution, the covariance matrix and Bayes' theorem all return "
          "in the machine learning course, and the covariance matrix connects to the eigenvalue theory from "
          "linear algebra."),
]

NOTES1 = """
<h1>Lecture notes 1: Probability and random variables</h1>

<h2>1. Sample space and events</h2>
<p>A <b>random experiment</b> is an experiment whose outcome cannot be predicted with certainty, although all possible outcomes are known in advance. The <b>sample space</b> &Omega; is the set of all possible outcomes. An <b>event</b> is a subset of the sample space. For one throw of a die, &Omega; = {1, 2, 3, 4, 5, 6} and the event A = "the result is even" is the subset {2, 4, 6}.</p>
<p>Events are combined with the usual set operations. The union A or B contains the outcomes that belong to A, to B, or to both. The intersection A and B contains the outcomes that belong to both. The complement A<sup>c</sup> contains the outcomes that are not in A. Two events are called <b>disjoint</b> (or mutually exclusive) if their intersection is empty.</p>

<h2>2. The axioms of probability</h2>
<p>A <b>probability measure</b> P assigns to every event A a number P(A) such that Kolmogorov's three axioms hold:</p>
<ul>
<li>P(A) is at least 0 for every event A.</li>
<li>P(&Omega;) = 1.</li>
<li>If A<sub>1</sub>, A<sub>2</sub>, ... are pairwise disjoint events, then P(A<sub>1</sub> or A<sub>2</sub> or ...) = P(A<sub>1</sub>) + P(A<sub>2</sub>) + ...</li>
</ul>
<p>Several rules follow from the axioms. The complement rule says P(A<sup>c</sup>) = 1 - P(A). The addition rule says P(A or B) = P(A) + P(B) - P(A and B). If all outcomes of a finite sample space are equally likely, then P(A) is the number of outcomes in A divided by the number of outcomes in &Omega;.</p>

<h2>3. Conditional probability and independence</h2>
<p>The <b>conditional probability</b> of A given B, where P(B) &gt; 0, is defined by P(A | B) = P(A and B) / P(B). It is the probability of A when we know that B has occurred. Rearranging gives the multiplication rule P(A and B) = P(A | B) P(B).</p>
<p>The events A and B are called <b>independent</b> if P(A and B) = P(A) P(B). Equivalently, when P(B) &gt; 0, A and B are independent if P(A | B) = P(A): knowing B tells us nothing about A. Note that independence is not the same as being disjoint. Two disjoint events with positive probabilities are always dependent, since if one occurs the other cannot.</p>

<h2>4. The law of total probability and Bayes' theorem</h2>
<p>Suppose that B<sub>1</sub>, ..., B<sub>k</sub> form a <b>partition</b> of &Omega;, that is, they are pairwise disjoint and their union is &Omega;. The <b>law of total probability</b> states that for any event A,</p>
<p>P(A) = P(A | B<sub>1</sub>) P(B<sub>1</sub>) + ... + P(A | B<sub>k</sub>) P(B<sub>k</sub>).</p>
<p><b>Bayes' theorem</b> reverses the direction of conditioning. For a partition B<sub>1</sub>, ..., B<sub>k</sub> and an event A with P(A) &gt; 0,</p>
<p>P(B<sub>j</sub> | A) = P(A | B<sub>j</sub>) P(B<sub>j</sub>) / P(A),</p>
<p>where the denominator P(A) is computed with the law of total probability. In the language of Bayesian inference, P(B<sub>j</sub>) is the <i>prior</i> probability, P(A | B<sub>j</sub>) is the <i>likelihood</i> and P(B<sub>j</sub> | A) is the <i>posterior</i> probability. Bayes' theorem is the basis of the naive Bayes classifier in machine learning.</p>

<h2>5. Worked example: a medical test</h2>
<p>A disease affects 1% of a population. A screening test is positive for 95% of the people who have the disease (the <i>sensitivity</i> is 0.95) and negative for 90% of the people who do not (the <i>specificity</i> is 0.90). A person is chosen at random and the test is positive. What is the probability that the person has the disease?</p>
<p>Let D be the event "has the disease" and + the event "positive test". We know P(D) = 0.01, P(+ | D) = 0.95 and P(+ | D<sup>c</sup>) = 1 - 0.90 = 0.10. The law of total probability gives</p>
<p>P(+) = 0.95 * 0.01 + 0.10 * 0.99 = 0.0095 + 0.0990 = 0.1085.</p>
<p>Bayes' theorem then gives</p>
<p>P(D | +) = 0.0095 / 0.1085 = 0.0876.</p>
<p>So only about 8.8% of the people with a positive test have the disease, although the test seems accurate. The reason is that the disease is rare: most positive results come from the large group of healthy people. This is sometimes called the base rate fallacy when it is ignored.</p>

<h2>6. Random variables</h2>
<p>A <b>random variable</b> X is a function that assigns a real number to each outcome in the sample space. We write P(X = x) or P(a &lt; X &lt;= b) for the probabilities of the events defined by X. Random variables are divided into two main types.</p>
<p>A random variable is <b>discrete</b> if it takes values in a finite or countably infinite set, for example the number of defective items in a batch. It is <b>continuous</b> if it can take any value in an interval and P(X = x) = 0 for every single value x, for example the lifetime of a component.</p>

<h2>7. Mass function, density function and distribution function</h2>
<p>For a discrete random variable the <b>probability mass function</b> (pmf) is p(x) = P(X = x). It satisfies p(x) &gt;= 0 and the sum of p(x) over all x equals 1.</p>
<p>For a continuous random variable the <b>probability density function</b> (pdf) f(x) is a function with f(x) &gt;= 0 such that</p>
<p>P(a &lt;= X &lt;= b) = the integral of f(x) from a to b, and the integral of f(x) over the whole real line equals 1.</p>
<p>The density is not a probability. Its value can exceed 1; only the area under the curve is a probability.</p>
<p>The <b>cumulative distribution function</b> (cdf) is defined for both types by F(x) = P(X &lt;= x). It is non-decreasing, tends to 0 as x tends to minus infinity and to 1 as x tends to plus infinity. For a continuous variable, F(x) is the integral of f(t) from minus infinity to x, and consequently f(x) = F'(x). Probabilities of intervals are obtained from the cdf as P(a &lt; X &lt;= b) = F(b) - F(a).</p>
<p><b>Example.</b> Let X have density f(x) = 2x for 0 &lt;= x &lt;= 1 and f(x) = 0 otherwise. The density integrates to 1, since the integral of 2x from 0 to 1 is 1. The cdf is F(x) = x<sup>2</sup> for 0 &lt;= x &lt;= 1, so P(X &lt;= 0.5) = 0.25 and P(0.5 &lt; X &lt;= 1) = 1 - 0.25 = 0.75.</p>

<h2>Summary</h2>
<ul>
<li>Probability is a measure on events that satisfies the three axioms.</li>
<li>P(A | B) = P(A and B) / P(B); A and B are independent if P(A and B) = P(A) P(B).</li>
<li>Bayes' theorem turns P(A | B) into P(B | A) using the prior and the law of total probability.</li>
<li>A pmf describes a discrete variable, a pdf a continuous one, and the cdf F(x) = P(X &lt;= x) describes both.</li>
</ul>
"""

NOTES2 = """
<h1>Lecture notes 2: Expectation, variance and common distributions</h1>

<h2>1. Expected value</h2>
<p>The <b>expected value</b> (or mean) of a random variable X describes the centre of its distribution. For a discrete variable with pmf p(x) it is E[X] = the sum of x p(x) over all x. For a continuous variable with pdf f(x) it is E[X] = the integral of x f(x) over the real line. More generally, for a function g, E[g(X)] is the sum of g(x) p(x), or the integral of g(x) f(x).</p>
<p>The expected value is <b>linear</b>: for constants a and b, E[aX + b] = a E[X] + b, and for any two random variables X and Y, E[X + Y] = E[X] + E[Y]. The last rule holds whether or not X and Y are independent, which makes it very useful. For example, if X is the number of heads in n tosses, write X as a sum of n indicator variables, each with mean 1/2, and conclude directly that E[X] = n/2.</p>

<h2>2. Variance and standard deviation</h2>
<p>The <b>variance</b> measures the spread around the mean: Var(X) = E[(X - E[X])<sup>2</sup>]. A convenient computing formula is Var(X) = E[X<sup>2</sup>] - (E[X])<sup>2</sup>. The <b>standard deviation</b> is the square root of the variance, SD(X) = sqrt(Var(X)), and has the same unit as X. For constants a and b, Var(aX + b) = a<sup>2</sup> Var(X); adding a constant does not change the spread.</p>

<h2>3. Covariance and correlation</h2>
<p>The <b>covariance</b> of X and Y is Cov(X, Y) = E[(X - E[X])(Y - E[Y])] = E[XY] - E[X] E[Y]. It is positive if X and Y tend to be large together and negative if one tends to be large when the other is small. Note that Cov(X, X) = Var(X). In general,</p>
<p>Var(X + Y) = Var(X) + Var(Y) + 2 Cov(X, Y).</p>
<p>If X and Y are independent, then Cov(X, Y) = 0 and the variances simply add. The converse is false: zero covariance does not imply independence.</p>
<p>The <b>correlation</b> is the standardised covariance, &rho;(X, Y) = Cov(X, Y) / (SD(X) SD(Y)). It is a unit-free number between -1 and 1, and it equals 1 or -1 exactly when Y is an increasing or decreasing linear function of X.</p>
<p>For a random vector with components X<sub>1</sub>, ..., X<sub>d</sub> the covariances are collected in the <b>covariance matrix</b> &Sigma;, whose entry in row i and column j is Cov(X<sub>i</sub>, X<sub>j</sub>). The matrix is symmetric and positive semidefinite, so it has real non-negative eigenvalues. The eigenvectors point in the directions of largest and smallest variance of the data, which is the idea behind principal component analysis.</p>

<h2>4. The binomial distribution</h2>
<p>Consider n independent trials, each succeeding with probability p. The number of successes X is said to have a <b>binomial distribution</b>, written X ~ Bin(n, p), with pmf P(X = k) = C(n, k) p<sup>k</sup> (1 - p)<sup>n-k</sup> for k = 0, 1, ..., n. Here C(n, k) = n! / (k! (n - k)!). The moments are E[X] = np and Var(X) = np(1 - p).</p>

<h2>5. The Poisson distribution</h2>
<p>The <b>Poisson distribution</b> models the number of events in a fixed interval when events occur independently at a constant average rate. If X ~ Po(&lambda;), then P(X = k) = e<sup>-&lambda;</sup> &lambda;<sup>k</sup> / k! for k = 0, 1, 2, ..., and E[X] = Var(X) = &lambda;. If a call centre receives on average 3 calls per minute, the probability of no call during a minute is e<sup>-3</sup> = 0.0498. The Poisson distribution approximates Bin(n, p) well when n is large and p is small, with &lambda; = np.</p>

<h2>6. The exponential distribution</h2>
<p>The <b>exponential distribution</b> models waiting times between Poisson events. If X ~ Exp(&lambda;), its pdf is f(x) = &lambda; e<sup>-&lambda;x</sup> for x &gt;= 0, its cdf is F(x) = 1 - e<sup>-&lambda;x</sup>, and E[X] = 1/&lambda;, Var(X) = 1/&lambda;<sup>2</sup>. It has the <b>memoryless property</b>: P(X &gt; s + t | X &gt; s) = P(X &gt; t). A component that has survived s hours is statistically as good as new.</p>

<h2>7. The normal distribution</h2>
<p>The <b>normal</b> (or Gaussian) distribution N(&mu;, &sigma;<sup>2</sup>) has the pdf f(x) = (1 / (&sigma; sqrt(2&pi;))) exp(-(x - &mu;)<sup>2</sup> / (2&sigma;<sup>2</sup>)). It is symmetric around &mu;, with E[X] = &mu; and Var(X) = &sigma;<sup>2</sup>. A linear function of a normal variable is again normal, and a sum of independent normal variables is normal. The <b>standard normal</b> distribution N(0, 1) has cdf denoted &Phi;(z); its values are tabulated. If X ~ N(&mu;, &sigma;<sup>2</sup>), then Z = (X - &mu;) / &sigma; ~ N(0, 1), so P(X &lt;= x) = &Phi;((x - &mu;) / &sigma;). By symmetry &Phi;(-z) = 1 - &Phi;(z).</p>
<p>Useful values are &Phi;(1) = 0.8413, &Phi;(1.645) = 0.9500 and &Phi;(1.96) = 0.9750. About 68% of the probability lies within one standard deviation of the mean, and 95% within 1.96 standard deviations.</p>

<h2>8. The central limit theorem</h2>
<p>Let X<sub>1</sub>, ..., X<sub>n</sub> be independent and identically distributed (iid) random variables with mean &mu; and finite variance &sigma;<sup>2</sup>, and let X-bar be their average. The <b>central limit theorem</b> (CLT) states that for large n the standardised average (X-bar - &mu;) / (&sigma; / sqrt(n)) is approximately N(0, 1), whatever the original distribution is. Equivalently, the sum S = X<sub>1</sub> + ... + X<sub>n</sub> is approximately N(n&mu;, n&sigma;<sup>2</sup>). A common rule of thumb is that n of about 30 is enough for moderately skewed distributions.</p>
<p><b>Example.</b> The lifetime of a lamp is exponential with mean 2 years, so &mu; = 2 and &sigma; = 2. For n = 100 lamps the average lifetime has mean 2 and standard deviation 2 / sqrt(100) = 0.2. The probability that the average exceeds 2.3 years is approximately</p>
<p>P(X-bar &gt; 2.3) = P(Z &gt; (2.3 - 2) / 0.2) = P(Z &gt; 1.5) = 1 - 0.9332 = 0.0668.</p>
<p>The CLT also explains why the normal distribution appears so often: measurement errors are sums of many small independent effects. In machine learning the Gaussian distribution is the standard noise model, which links the method of least squares to maximum likelihood (Lecture 3).</p>

<h2>Summary</h2>
<ul>
<li>E[X] is linear; Var(X) = E[X<sup>2</sup>] - (E[X])<sup>2</sup>; Var(aX + b) = a<sup>2</sup> Var(X).</li>
<li>Bin(n, p) has mean np and variance np(1 - p); Po(&lambda;) has mean and variance &lambda;; Exp(&lambda;) has mean 1/&lambda;.</li>
<li>Standardise with Z = (X - &mu;) / &sigma; to use the table of &Phi;.</li>
<li>CLT: averages of iid variables are approximately normal with standard deviation &sigma; / sqrt(n).</li>
</ul>
"""

NOTES3 = """
<h1>Lecture notes 3: Estimation</h1>

<h2>1. Populations, samples and estimators</h2>
<p>In statistics we observe a <b>sample</b> x<sub>1</sub>, ..., x<sub>n</sub>, which we model as realisations of independent and identically distributed random variables X<sub>1</sub>, ..., X<sub>n</sub> from some distribution that depends on an unknown <b>parameter</b> &theta;. A <b>statistic</b> is any function of the sample. An <b>estimator</b> of &theta; is a statistic &theta;-hat = g(X<sub>1</sub>, ..., X<sub>n</sub>) used to guess the value of &theta;. The number that the estimator takes for the observed data is called the <b>estimate</b>. Since the estimator is a function of random variables, it is itself a random variable with a distribution, called its sampling distribution.</p>

<h2>2. Bias and consistency</h2>
<p>The <b>bias</b> of an estimator is E[&theta;-hat] - &theta;. An estimator is called <b>unbiased</b> if its bias is zero for every value of &theta;. The <b>mean squared error</b> is MSE = E[(&theta;-hat - &theta;)<sup>2</sup>] = Var(&theta;-hat) + bias<sup>2</sup>, so a small bias may be accepted in return for a smaller variance.</p>
<p>An estimator is <b>consistent</b> if it converges in probability to &theta; as n tends to infinity: for every &epsilon; &gt; 0, P(|&theta;-hat - &theta;| &gt; &epsilon;) tends to 0. Intuitively, with enough data we find the right answer. An unbiased estimator whose variance tends to 0 is consistent.</p>

<h2>3. The sample mean and the sample variance</h2>
<p>The <b>sample mean</b> is X-bar = (X<sub>1</sub> + ... + X<sub>n</sub>) / n. By linearity E[X-bar] = &mu;, and by independence Var(X-bar) = &sigma;<sup>2</sup>/n. Hence X-bar is unbiased and consistent for &mu;. Its standard deviation &sigma;/sqrt(n) is called the standard error.</p>
<p>The <b>sample variance</b> is s<sup>2</sup> = (1 / (n - 1)) times the sum of (X<sub>i</sub> - X-bar)<sup>2</sup>. The divisor n - 1 is chosen so that E[s<sup>2</sup>] = &sigma;<sup>2</sup>. If we divide by n instead, the expectation is ((n - 1)/n) &sigma;<sup>2</sup>, so that version is biased, although the bias vanishes when n grows.</p>

<h2>4. Maximum likelihood estimation</h2>
<p>The <b>likelihood function</b> of the sample is the joint density (or pmf) viewed as a function of the parameter: L(&theta;) = f(x<sub>1</sub>; &theta;) f(x<sub>2</sub>; &theta;) ... f(x<sub>n</sub>; &theta;). The <b>maximum likelihood estimator</b> (MLE) is the value of &theta; that maximises L(&theta;), that is, the parameter that makes the observed data most probable. Since the logarithm is increasing, we usually maximise the log-likelihood l(&theta;) = ln L(&theta;), which turns the product into a sum. The recipe is: write l(&theta;), differentiate, set the derivative to zero, solve, and check that it is a maximum.</p>
<p><b>Exponential distribution.</b> Let x<sub>1</sub>, ..., x<sub>n</sub> be observations from Exp(&lambda;). Then</p>
<p>l(&lambda;) = n ln &lambda; - &lambda; (x<sub>1</sub> + ... + x<sub>n</sub>).</p>
<p>Setting the derivative n/&lambda; - (x<sub>1</sub> + ... + x<sub>n</sub>) to zero gives &lambda;-hat = n / (x<sub>1</sub> + ... + x<sub>n</sub>) = 1 / x-bar. The second derivative is -n/&lambda;<sup>2</sup>, which is negative, so this is a maximum. The estimate of the mean lifetime 1/&lambda; is the sample average.</p>
<p><b>Normal distribution.</b> Let x<sub>1</sub>, ..., x<sub>n</sub> be observations from N(&mu;, &sigma;<sup>2</sup>). Then</p>
<p>l(&mu;, &sigma;<sup>2</sup>) = -(n/2) ln(2&pi;) - (n/2) ln(&sigma;<sup>2</sup>) - (1 / (2&sigma;<sup>2</sup>)) times the sum of (x<sub>i</sub> - &mu;)<sup>2</sup>.</p>
<p>Differentiating with respect to &mu; and setting the result to zero gives &mu;-hat = x-bar. Differentiating with respect to &sigma;<sup>2</sup> gives &sigma;<sup>2</sup>-hat = (1/n) times the sum of (x<sub>i</sub> - x-bar)<sup>2</sup>. The MLE of the variance divides by n and is therefore biased, but it is consistent. Note that maximising the normal log-likelihood in &mu; is the same as minimising the sum of squared deviations, which is why least squares and maximum likelihood coincide for Gaussian noise.</p>
<p>The MLE has attractive large-sample properties: it is consistent, asymptotically normal, and asymptotically efficient. In machine learning, training a model by minimising the negative log-likelihood (cross-entropy) is maximum likelihood estimation.</p>

<h2>5. Confidence intervals</h2>
<p>A point estimate does not tell us how precise it is. A <b>confidence interval</b> with confidence level 1 - &alpha; is an interval (L, U), computed from the sample, that covers the true parameter with probability 1 - &alpha; before the data are collected. A 95% interval means that if we repeated the experiment many times, about 95% of the intervals would contain the true value. It does not mean that the parameter lies in the one computed interval with probability 0.95; the parameter is fixed, the interval is random.</p>
<p><b>Known variance.</b> If the data are normal (or n is large) and &sigma; is known, then (X-bar - &mu;) / (&sigma;/sqrt(n)) ~ N(0, 1), and a confidence interval for &mu; is x-bar +/- z<sub>&alpha;/2</sub> &sigma;/sqrt(n), where z<sub>0.025</sub> = 1.96 for 95% and z<sub>0.005</sub> = 2.576 for 99%. Example: n = 16, x-bar = 100, &sigma; = 8. The standard error is 8/4 = 2 and the 95% interval is 100 +/- 1.96 * 2 = 100 +/- 3.92, i.e. (96.08, 103.92).</p>
<p><b>Unknown variance.</b> In practice &sigma; is unknown and replaced by s. For normal data the statistic T = (X-bar - &mu;) / (s/sqrt(n)) has a <b>t-distribution</b> with n - 1 degrees of freedom. The t-distribution is symmetric like the normal but has heavier tails; it approaches N(0, 1) as the degrees of freedom grow. The interval is x-bar +/- t<sub>&alpha;/2, n-1</sub> s/sqrt(n).</p>
<p><b>Example.</b> A sample of n = 25 measurements has x-bar = 50 and s = 10. The standard error is 10 / sqrt(25) = 2, and from the table t<sub>0.025, 24</sub> = 2.064. The 95% confidence interval is 50 +/- 2.064 * 2 = 50 +/- 4.13, that is (45.87, 54.13). With the normal value 1.96 we would get the too narrow interval 50 +/- 3.92.</p>
<p>The width of the interval is proportional to 1/sqrt(n): to halve it, we need four times as many observations. A higher confidence level gives a wider interval.</p>

<h2>Summary</h2>
<ul>
<li>An estimator is a random variable; judge it by bias, variance (MSE) and consistency.</li>
<li>The sample mean is unbiased for &mu;; s<sup>2</sup> with divisor n - 1 is unbiased for &sigma;<sup>2</sup>.</li>
<li>The MLE maximises the log-likelihood: &lambda;-hat = 1/x-bar for the exponential, &mu;-hat = x-bar for the normal.</li>
<li>Confidence interval for a mean with unknown variance: x-bar +/- t s/sqrt(n) with n - 1 degrees of freedom.</li>
</ul>
"""

SLIDES4 = [
    ("Hypothesis testing: the idea", [
        "A hypothesis test decides between two competing claims about a population using sample data",
        "Null hypothesis H0: the default claim, e.g. mu = 100 (no effect, no difference)",
        "Alternative hypothesis H1: what we want evidence for, e.g. mu is not 100 (two-sided)",
        "We never prove H0; we either reject it or fail to reject it",
    ]),
    ("Test statistic and p-value", [
        "A test statistic summarises the data into one number whose distribution under H0 is known",
        "The p-value is the probability, if H0 is true, of a result at least as extreme as the one observed",
        "A small p-value means the data are surprising under H0 and speak against it",
        "The p-value is not the probability that H0 is true",
    ]),
    ("Significance level and errors", [
        "The significance level alpha is fixed in advance, typically 0.05; reject H0 if p is below alpha",
        "Type I error: rejecting H0 when it is true; its probability is alpha",
        "Type II error: failing to reject H0 when it is false; its probability is called beta",
        "The power of a test is 1 - beta, the chance of detecting a real effect",
        "Larger samples increase power without increasing alpha",
    ]),
    ("The one-sample t-test", [
        "Data: iid normal observations with unknown variance; test H0: mu = mu0",
        "Test statistic: t = (x-bar - mu0) / (s / sqrt(n)), which has a t-distribution with n - 1 df under H0",
        "Two-sided test: reject H0 if |t| exceeds the critical value t(alpha/2, n-1)",
        "One-sided test: use the critical value t(alpha, n-1) and look only at the relevant tail",
    ]),
    ("Example: a t-test", [
        "A filling machine should give mu0 = 100 g. Sample: n = 16, x-bar = 104, s = 8",
        "Standard error: 8 / sqrt(16) = 2, so t = (104 - 100) / 2 = 2.0 with 15 degrees of freedom",
        "Critical value for alpha = 0.05, two-sided: t(0.025, 15) = 2.131",
        "Since 2.0 is less than 2.131 we do not reject H0; the two-sided p-value is about 0.064",
        "The interval x-bar +/- 2.131 * 2 = (99.74, 108.26) contains 100, in agreement with the test",
    ]),
    ("Simple linear regression", [
        "Model: y_i = a + b x_i + e_i, where the errors e_i are independent with mean 0 and variance sigma^2",
        "Least squares chooses a and b to minimise the sum of squared residuals",
        "Slope: b = S_xy / S_xx, where S_xy = sum (x_i - x-bar)(y_i - y-bar) and S_xx = sum (x_i - x-bar)^2",
        "Intercept: a = y-bar - b x-bar, so the line passes through the point (x-bar, y-bar)",
        "With normal errors, least squares is the maximum likelihood estimate",
    ]),
    ("Residuals", [
        "The fitted value is y-hat_i = a + b x_i and the residual is e_i = y_i - y-hat_i",
        "With an intercept in the model, the residuals always sum to zero",
        "Plot residuals against fitted values: a random cloud supports the model",
        "A curved pattern suggests a non-linear relationship; a funnel shape suggests unequal variance",
    ]),
    ("The coefficient of determination", [
        "Total variation: SST = sum (y_i - y-bar)^2; unexplained variation: SSE = sum of squared residuals",
        "R squared = 1 - SSE / SST is the fraction of the variation in y explained by the regression",
        "In simple regression R squared equals the squared sample correlation between x and y",
        "A high R squared does not prove causation and says nothing about whether the model is correct",
    ]),
    ("Regression example", [
        "Data: x = 1, 2, 3, 4, 5 and y = 2.1, 3.9, 6.2, 7.8, 10.0; x-bar = 3, y-bar = 6",
        "S_xx = 10 and S_xy = 19.7, so the slope is b = 1.97 and the intercept is a = 6 - 1.97 * 3 = 0.09",
        "Residuals: 0.04, -0.13, 0.20, -0.17, 0.06; they sum to zero and SSE = 0.091",
        "SST = 38.9, so R squared = 1 - 0.091 / 38.9 = 0.998",
        "Connection to machine learning: this is linear regression fitted by least squares",
    ]),
]

EX2 = [
    ("h1", "MS1402 Exercise set 2"),
    ("p", "Topics: Bayes' theorem, expectation and variance, the normal distribution, the central limit "
          "theorem, maximum likelihood, confidence intervals and hypothesis testing. Use the formula sheet "
          "and the tables of the standard normal and t-distributions."),

    ("h2", "Problem 1: Bayes' theorem"),
    ("p", "A factory has two machines. Machine A makes 60% of the items and machine B makes 40%. Two percent "
          "of the items from A are defective and five percent of the items from B are defective. An item is "
          "chosen at random and found to be defective. What is the probability that it was made by machine A?"),
    ("p", "Solution: Let A and B be the events that the item comes from the respective machine, and D that it "
          "is defective. We know P(A) = 0.6, P(B) = 0.4, P(D | A) = 0.02 and P(D | B) = 0.05. By the law of "
          "total probability P(D) = 0.02 * 0.6 + 0.05 * 0.4 = 0.012 + 0.020 = 0.032. By Bayes' theorem "
          "P(A | D) = P(D | A) P(A) / P(D) = 0.012 / 0.032 = 0.375. Although A makes most of the items, "
          "only 37.5% of the defective ones come from A, because B has the higher defect rate."),

    ("h2", "Problem 2: Expectation and variance"),
    ("p", "The random variable X takes the values 0, 1, 2 and 3 with probabilities 0.1, 0.3, 0.4 and 0.2. "
          "(a) Compute E[X], Var(X) and the standard deviation. (b) Let Y = 3X - 2. Find E[Y] and Var(Y)."),
    ("p", "Solution: (a) E[X] = 0 * 0.1 + 1 * 0.3 + 2 * 0.4 + 3 * 0.2 = 0.3 + 0.8 + 0.6 = 1.7. Next "
          "E[X^2] = 0 * 0.1 + 1 * 0.3 + 4 * 0.4 + 9 * 0.2 = 0.3 + 1.6 + 1.8 = 3.7. Then "
          "Var(X) = E[X^2] - (E[X])^2 = 3.7 - 2.89 = 0.81, and the standard deviation is sqrt(0.81) = 0.9. "
          "(b) By linearity E[Y] = 3 * 1.7 - 2 = 3.1. The constant does not affect the variance, and the "
          "factor is squared: Var(Y) = 3^2 * 0.81 = 7.29."),

    ("h2", "Problem 3: Normal probabilities"),
    ("p", "The height of adult men in a population is normally distributed with mean 170 cm and standard "
          "deviation 8 cm. Find (a) the probability that a man is taller than 182 cm, (b) the probability "
          "that the height is between 160 and 178 cm, and (c) the height that is exceeded by only 10% of "
          "the men."),
    ("p", "Solution: Let X ~ N(170, 8^2). (a) z = (182 - 170) / 8 = 1.5, so P(X > 182) = 1 - Phi(1.5) = "
          "1 - 0.9332 = 0.0668. (b) The z-values are (160 - 170) / 8 = -1.25 and (178 - 170) / 8 = 1.0. "
          "Hence P(160 < X < 178) = Phi(1.0) - Phi(-1.25) = 0.8413 - (1 - 0.8944) = 0.8413 - 0.1056 = "
          "0.7357. (c) We need x with P(X > x) = 0.10, that is Phi(z) = 0.90, which gives z = 1.2816. "
          "Then x = 170 + 1.2816 * 8 = 180.25 cm."),

    ("h2", "Problem 4: The central limit theorem"),
    ("p", "A lift is loaded with 36 boxes. The weights of the boxes are independent with mean 20 kg and "
          "standard deviation 6 kg. Approximate the probability that the total weight exceeds 738 kg. "
          "Why is the approximation justified?"),
    ("p", "Solution: Let S be the total weight. Then E[S] = 36 * 20 = 720 kg and Var(S) = 36 * 6^2 = 1296, so "
          "SD(S) = 36 kg. By the central limit theorem S is approximately N(720, 36^2), because S is a sum "
          "of 36 independent identically distributed variables with finite variance. Then z = (738 - 720) / "
          "36 = 0.5 and P(S > 738) is approximately 1 - Phi(0.5) = 1 - 0.6915 = 0.3085. The same answer "
          "is obtained from the average weight: it has mean 20 and standard deviation 6 / 6 = 1, and "
          "738 / 36 = 20.5 corresponds to z = 0.5."),

    ("h2", "Problem 5: Maximum likelihood"),
    ("p", "The number of faults per day in a machine is modelled as Poisson with parameter lambda. During "
          "8 days the following numbers of faults were observed: 2, 3, 1, 4, 0, 2, 3, 3. Derive the "
          "maximum likelihood estimator of lambda and compute the estimate."),
    ("p", "Solution: The pmf is P(X = x) = e^(-lambda) lambda^x / x!. The likelihood is L(lambda) = product "
          "of e^(-lambda) lambda^(x_i) / x_i!, so the log-likelihood is l(lambda) = -n lambda + "
          "(sum x_i) ln(lambda) - sum ln(x_i!). The derivative is -n + (sum x_i) / lambda, which is zero "
          "for lambda = (sum x_i) / n = x-bar. The second derivative is -(sum x_i) / lambda^2, which is "
          "negative, so this is a maximum. The MLE is the sample mean. Here the sum of the observations "
          "is 2 + 3 + 1 + 4 + 0 + 2 + 3 + 3 = 18 and n = 8, so lambda-hat = 18 / 8 = 2.25 faults per day."),

    ("h2", "Problem 6: Confidence interval"),
    ("p", "A random sample of n = 36 batteries has mean lifetime x-bar = 12.4 hours and sample standard "
          "deviation s = 3.6 hours. Assume that lifetimes are approximately normal. Construct a 95% "
          "confidence interval for the true mean lifetime."),
    ("p", "Solution: The variance is unknown, so we use the t-distribution with n - 1 = 35 degrees of "
          "freedom. From the table t(0.025, 35) = 2.030. The standard error is s / sqrt(n) = 3.6 / 6 = 0.6. "
          "The margin of error is 2.030 * 0.6 = 1.218, and the interval is 12.4 +/- 1.218, that is "
          "(11.18, 13.62) hours. If we had used the normal value 1.96, we would have obtained the slightly "
          "narrower interval 12.4 +/- 1.176. With 35 degrees of freedom the difference is small."),

    ("h2", "Problem 7: Hypothesis test"),
    ("p", "A producer claims that the mean content of a bottle is at least 50 cl. A consumer organisation "
          "measures 9 bottles and finds the mean 49.2 cl and the standard deviation 1.5 cl. Assume normally "
          "distributed contents. Test at the 5% significance level whether the mean content is less than "
          "50 cl."),
    ("p", "Solution: The hypotheses are H0: mu = 50 against H1: mu < 50 (one-sided). The test statistic is "
          "t = (x-bar - mu0) / (s / sqrt(n)) = (49.2 - 50) / (1.5 / 3) = -0.8 / 0.5 = -1.6, with n - 1 = 8 "
          "degrees of freedom. We reject H0 if t is smaller than -t(0.05, 8) = -1.860. Since -1.6 is not "
          "below -1.860, we do not reject H0. The one-sided p-value is P(T less than -1.6), which is about "
          "0.074 and larger than 0.05. There is not sufficient evidence at the 5% level that the bottles "
          "contain less than 50 cl. Note that this does not prove that the producer is right: with only "
          "9 bottles the test has low power."),
]

DOCS = [
    {
        "file": "MS1402 Course PM.docx",
        "kind": "docx",
        "title": "MS1402 Course PM",
        "content": PM,
    },
    {
        "file": "MS1402 Lecture notes 1 - Probability and random variables.pdf",
        "kind": "notes_pdf",
        "title": "MS1402 Lecture notes 1 - Probability and random variables",
        "content": NOTES1,
    },
    {
        "file": "MS1402 Lecture notes 2 - Expectation, variance and common distributions.pdf",
        "kind": "notes_pdf",
        "title": "MS1402 Lecture notes 2 - Expectation, variance and common distributions",
        "content": NOTES2,
    },
    {
        "file": "MS1402 Lecture notes 3 - Estimation.pdf",
        "kind": "notes_pdf",
        "title": "MS1402 Lecture notes 3 - Estimation",
        "content": NOTES3,
    },
    {
        "file": "MS1402 Lecture 4 - Hypothesis testing and regression.pdf",
        "kind": "slides_pdf",
        "title": "MS1402 Lecture 4 - Hypothesis testing and regression",
        "content": SLIDES4,
    },
    {
        "file": "MS1402 Exercise set 2.docx",
        "kind": "docx",
        "title": "MS1402 Exercise set 2",
        "content": EX2,
    },
]
