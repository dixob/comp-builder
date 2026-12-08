import copy
import json
from pathlib import Path
import unittest
from history_policy import SEASON_START_MS, compact_match, match_exclusion

MATCH = json.loads((Path(__file__).parent / 'fixtures/recorded-flex-match.json').read_text())
START = MATCH['info']['gameStartTimestamp']
DAY = 86400000


class HistoryPolicyTests(unittest.TestCase):
    def test_season_queue_and_remake_boundaries(self):
        match = copy.deepcopy(MATCH)
        info = match['info']
        info.update(gameStartTimestamp=SEASON_START_MS, gameDuration=300)
        self.assertIsNone(match_exclusion(match, {}))
        for key, value, reason in [('queueId', 420, 'queue'),
                                   ('gameDuration', 299, 'remake'),
                                   ('gameStartTimestamp', SEASON_START_MS - 1, 'expired')]:
            with self.subTest(key=key):
                self.assertEqual(match_exclusion({**match, 'info': {**info, key: value}}, {}), reason)

    def test_incomplete_transport_is_not_a_game(self):
        incomplete = copy.deepcopy(MATCH)
        incomplete['info']['participants'] = []
        self.assertEqual(match_exclusion(incomplete, {}, START), 'invalid')

    def test_portable_ledger_keeps_real_attribution_and_outcomes(self):
        compact = compact_match(MATCH)
        self.assertEqual(compact, MATCH)
        self.assertEqual(len(compact['info']['participants']), 10)
        self.assertEqual(sum(bool(p['win']) for p in compact['info']['participants']), 5)


if __name__ == '__main__':
    unittest.main()
