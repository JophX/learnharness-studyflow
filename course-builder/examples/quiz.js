quiz: [
  { q: 'What does regret measure in a bandit problem?',
    opts: ['The wins lost compared with always playing the best plan', 'The number of games a plan has lost', 'How much the win-rate estimates changed over time', 'The number of games spent exploring'], a: 0,
    why: 'Regret is <span class="tex">\\sum_k \\Delta_k\\, \\mathbb{E}[N_k]</span>: plays of each worse plan, times how much worse it is. Exploring the plan that turns out to be best costs nothing.' },
  { q: 'ε-greedy with a fixed ε = 0.1 has regret that grows in proportion to the number of games. Why?',
    opts: ['It explores at the same rate for ever, paying about ε times the average gap on every game', 'It never finds the best plan', 'Its win-rate averages never settle', 'It explores too little at the start'], a: 0,
    why: 'Once the best plan is known, exploring is pure cost: <span class="tex">0.1 \\times 0.06 = 0.006</span> wins per game on the casino plans (drill D4), for ever. A decaying ε, UCB1 and Thompson sampling all make the cost per game shrink.' },
  { q: 'Where does the <span class="tex">\\sqrt{2\\ln t/n}</span> in UCB1 come from?',
