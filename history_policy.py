"""Shared local history policy and portable match ledger (no network calls)."""
from datetime import datetime

# NA ranked reset in Riot patch 26.1 (noon Pacific).
SEASON_START = "2026-01-08T20:00:00Z"
SEASON_START_MS = int(datetime.fromisoformat(SEASON_START.replace("Z", "+00:00")).timestamp() * 1000)
HISTORY_POLICY = "2026-ranked-flex-v1"

PROFILE_FIELDS = (
    "physicalDamageDealtToChampions", "magicDamageDealtToChampions",
    "trueDamageDealtToChampions", "totalDamageTaken", "damageSelfMitigated",
    "timeCCingOthers", "totalDamageShieldedOnTeammates",
)
PARTICIPANT_FIELDS = (
    "puuid", "teamId", "championId", "teamPosition", "win", "kills", "deaths",
    "assists", "totalMinionsKilled", "neutralMinionsKilled",
    "totalDamageDealtToChampions", "goldEarned", "riotIdGameName",
    "riotIdTagline", "summonerName", *PROFILE_FIELDS,
)
INFO_FIELDS = (
    "gameStartTimestamp", "gameEndTimestamp", "gameCreation", "gameDuration",
    "queueId", "gameVersion",
)


def match_exclusion(match, config, now_ms=None):
    info = match.get("info") or {}
    timestamp = info.get("gameStartTimestamp") or info.get("gameCreation") or 0
    if not timestamp or not info.get("participants") or not (match.get("metadata") or {}).get("matchId"):
        return "invalid"
    if info.get("queueId") != 440:
        return "queue"
    if timestamp < SEASON_START_MS:
        return "expired"
    if not info.get("gameDuration"):
        return "invalid"
    if info["gameDuration"] < 300:
        return "remake"
    return None


def compact_match(match):
    """Keep the real fields used by aggregation, attribution and evaluation."""
    info = match["info"]
    return {
        "metadata": {"matchId": match["metadata"]["matchId"]},
        "info": {
            **{key: info[key] for key in INFO_FIELDS if key in info},
            "participants": [
                {key: part[key] for key in PARTICIPANT_FIELDS if key in part}
                for part in info["participants"]
            ],
        },
    }
