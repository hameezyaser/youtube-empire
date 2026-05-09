"""
trends.py
Fetches UK trending searches and rising finance queries via Google Trends (pytrends).
Outputs JSON to stdout. Called by trend-scout.js.
Usage: python scripts/trends.py
"""

import json
import sys
import time
from pytrends.request import TrendReq

FINANCE_SEEDS = [
    'ISA UK', 'HMRC tax', 'Universal Credit', 'UK pension',
    'council tax', 'child benefit', 'UK credit score', 'self assessment',
    'salary sacrifice', 'side hustle tax UK',
]

def fetch_rising_queries(seed):
    """Get 'rising' related queries for a seed term in the UK over the past 7 days."""
    try:
        pytrends = TrendReq(hl='en-GB', tz=0, timeout=(10, 25))
        pytrends.build_payload([seed], geo='GB', timeframe='now 7-d')
        related = pytrends.related_queries()
        rising = related.get(seed, {}).get('rising')
        if rising is None or rising.empty:
            # Fall back to 'top' queries if no rising data
            top = related.get(seed, {}).get('top')
            if top is None or top.empty:
                return []
            return list(top['query'].values[:5])
        return list(rising['query'].values[:5])  # top 5 rising per seed
    except Exception as e:
        print(f"[trends.py] related_queries error for '{seed}': {e}", file=sys.stderr)
        return []

def main():
    import random
    results = {'trending': [], 'rising': {}}

    # Rotate through seeds — only query 4 per run to avoid 429s
    # Seeds are rotated by day-of-week so all 10 get covered across the week
    import datetime
    day_offset = datetime.datetime.now().weekday() * 4 % len(FINANCE_SEEDS)
    seeds_today = FINANCE_SEEDS[day_offset:day_offset + 4] or FINANCE_SEEDS[:4]

    for seed in seeds_today:
        rising = fetch_rising_queries(seed)
        if rising:
            results['rising'][seed] = rising
        time.sleep(random.uniform(4, 7))  # randomised delay to avoid 429

    print(json.dumps(results))

if __name__ == '__main__':
    main()
