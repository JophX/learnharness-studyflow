# Topic
Cross-entropy loss: what it is, where it comes from, and how to read it in a real training log.

# Who I am
A computer science master's student building an AI that plays a real-time strategy game, trained by imitation learning. Maths background: multivariable calculus, linear algebra and statistics, strong but rusty. Python at tutorial level, writing small numpy programs is fine. I got a question about cross-entropy wrong on a diagnostic quiz. I can run a training script, but when it prints a loss number I can't say whether it is good, or why.

# Goal
Look at a printed cross-entropy loss and say what it means, compare it with sensible baselines, derive it and its gradient by hand, and implement it safely, including with illegal-action masks.

# Time
Two hours a day.

# Limits
Exactly 2 lessons. This is a short course.

# Material
imitate-excerpt.py is the part of my training code that computes a masked cross-entropy. Use it in the lesson on implementation: explain what those lines do, and say nothing about the rest of my code, which you have not seen.
