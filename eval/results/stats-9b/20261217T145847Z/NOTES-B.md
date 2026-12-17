# Human-human agreement (labeller A vs labeller B)

99 items were finished by both labellers (B's export `labels-B.json`, sha256 `f1363506dbf47f9629dcd2a943c5d0c6841f0f647f9017b96c8b84d9a168d9a0`; labeller B labelled the full set on the same page as A (not the 30-item packet page), so every item that both finished is used). Case-bootstrap intervals, 10,000 resamples, seed 20261214.

## A vs B

- answer acceptable (yes/no): kappa 0.76 [0.56, 0.92], raw agreement 0.88 [0.78, 0.96] (99 units, 20 cases)
- pass derived from human scores (combined >= 0.7): kappa 0.84 [0.71, 0.94], raw agreement 0.92 [0.86, 0.97] (99 units, 20 cases)
- claim support (supported / not supported): kappa 0.89 [0.79, 0.97], raw agreement 0.96 [0.93, 0.99] (429 units, 20 cases)
- key point presence, linear-weighted (absent < partial < present): kappa 0.92 [0.87, 0.96], raw agreement 0.92 [0.89, 0.96] (692 units, 20 cases)

## Each labeller against the judge on the same items

- human A vs judge (same items): answer acceptable (human yes/no) vs judge pass: kappa 0.57 [0.39, 0.74], raw agreement 0.79 [0.69, 0.88] (99 units, 20 cases)
- human B vs judge (same items): answer acceptable (human yes/no) vs judge pass: kappa 0.65 [0.46, 0.83], raw agreement 0.83 [0.73, 0.92] (99 units, 20 cases)

## The 30 packet items only (30 finished by both; the draw planned before B labelled)

- answer acceptable (yes/no): kappa 0.73 [0.45, 1.00], raw agreement 0.87 [0.72, 1.00] (30 units, 17 cases)
- pass derived from human scores (combined >= 0.7): kappa 0.93 [0.80, 1.00], raw agreement 0.97 [0.90, 1.00] (30 units, 17 cases)
- claim support (supported / not supported): kappa 0.90 [0.75, 1.00], raw agreement 0.96 [0.92, 1.00] (127 units, 16 cases)
- key point presence, linear-weighted (absent < partial < present): kappa 0.91 [0.87, 0.95], raw agreement 0.92 [0.89, 0.96] (206 units, 17 cases)

The 30-item subset is a consistency check on the planned design; the full set is the estimate to cite. Read kappa with the width of the interval.
