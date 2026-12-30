"""Share right per arm, averaged over things, with a 95 % bootstrap interval over things.

When every thing scores the same the bootstrap has no width, so the exact bound for n of n (or 0 of n) things is given.

Input: JSON Lines, one row a picture: {"arm": str, "thing": str, "right": bool}.
"""

import json
import random
import sys
from collections import defaultdict

_DRAWS = 4000


def main(path: str) -> None:
    arms: dict[str, dict[str, list[bool]]] = defaultdict(lambda: defaultdict(list))
    with open(path, encoding='utf-8') as file:
        for line in filter(str.strip, file):
            row = json.loads(line)
            arms[row['arm']][row['thing']].append(row['right'])

    for arm, things in arms.items():
        shares = [sum(rights) / len(rights) for rights in things.values()]
        # Drawing things, not pictures: several photos of one thing are one case.
        draws = random.Random(1)
        means = sorted(sum(draws.choices(shares, k=len(shares))) / len(shares) for _ in range(_DRAWS))
        low, high = means[int(_DRAWS * 0.025)], means[int(_DRAWS * 0.975) - 1]
        exact = 0.025 ** (1 / len(shares))
        if min(shares) == 1:
            low = exact
        elif max(shares) == 0:
            high = 1 - exact
        pictures = sum(map(len, things.values()))
        print(
            f'{arm}: {sum(shares) / len(shares):.0%} [{low:.0%} to {high:.0%}], '
            f'{len(things)} things, {pictures} pictures'
        )


if __name__ == '__main__':
    if len(sys.argv) != 2:
        sys.exit('usage: score.py ROWS.jsonl')
    main(sys.argv[1])
