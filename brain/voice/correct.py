"""Speech-to-text correction layer: vocabulary biasing, post-correction and fuzzy matching.

Pure Python, no model calls, microseconds per utterance.

* ``build_vocab_prompt``  - dynamic Whisper ``initial_prompt`` (apps, sites, contacts, note titles).
* ``postcorrect``         - fixes known mis-hearings ("end" -> "and", "tap" -> "snap", "4D" -> "40", ...).
* ``is_hallucination``    - drops what Whisper invents on silence ("You.", "Thanks for watching").
* ``format_dictation``    - spoken punctuation, sentence capitalisation and proper nouns for typed text.
* ``phonetic_key`` / ``edit_distance`` / ``best_match`` - fuzzy matching for command words and names.
"""

from __future__ import annotations

import re
import sqlite3
import time
from collections.abc import Iterable
from pathlib import Path

# --------------------------------------------------------------------------------------
# fuzzy matching primitives
# --------------------------------------------------------------------------------------


def edit_distance(a: str, b: str) -> int:
    """Damerau-Levenshtein (adjacent transpositions count as one edit)."""
    if a == b:
        return 0
    if not a:
        return len(b)
    if not b:
        return len(a)
    prev2: list[int] | None = None
    prev = list(range(len(b) + 1))
    for i, ca in enumerate(a, 1):
        cur = [i] + [0] * len(b)
        for j, cb in enumerate(b, 1):
            cost = 0 if ca == cb else 1
            cur[j] = min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost)
            if prev2 is not None and i > 1 and j > 1 and ca == b[j - 2] and a[i - 2] == cb:
                cur[j] = min(cur[j], prev2[j - 2] + 1)
        prev2, prev = prev, cur
    return prev[-1]


_PH_RULES: list[tuple[str, str]] = [
    (r"^(?:kn|gn|pn|wr)", "n"), (r"^x", "s"), (r"^wh", "w"), (r"mb$", "m"),
    (r"ph", "f"), (r"gh(?=t)", ""), (r"ck", "k"), (r"sch", "sk"), (r"tch", "x"), (r"dg", "j"),
    (r"sh", "x"), (r"ch", "x"), (r"th", "0"), (r"q", "k"), (r"x", "ks"), (r"z", "s"), (r"v", "f"),
    (r"c(?=[eiy])", "s"), (r"c", "k"), (r"g(?=[eiy])", "j"), (r"d(?=j)", ""), (r"w(?![aeiou])", ""),
]


def phonetic_key(word: str) -> str:
    """A small metaphone-like key: 'terminal' and 'terminol' share one, so do 'lunch' and 'launch'."""
    w = re.sub(r"[^a-z]", "", word.lower())
    if not w:
        return ""
    for pat, rep in _PH_RULES:
        w = re.sub(pat, rep, w)
    w = re.sub(r"(.)\1+", r"\1", w)  # collapse doubles
    first, rest = w[0], w[1:]
    rest = re.sub(r"[aeiouyh]", "", rest)  # vowels carry little signal in mis-hearings
    rest = re.sub(r"(.)\1+", r"\1", rest)
    key = first + rest
    # plural and tense endings should not change the key
    return key[:-1] if len(key) > 3 and key.endswith("s") else key


def _singular(w: str) -> str:
    if len(w) > 4 and w.endswith("ies"):
        return w[:-3] + "y"
    if len(w) > 3 and w.endswith("s") and not w.endswith("ss"):
        return w[:-1]
    return w


def best_match(word: str, vocab: Iterable[str], max_dist: int = 2, min_len: int = 4) -> str | None:
    """Closest vocabulary entry to ``word`` by edit distance and phonetic key, or None.

    Short words are only matched exactly (too ambiguous); the allowed distance grows with length.
    """
    w = word.lower().strip()
    if len(w) < min_len:
        return None
    allowed = 1 if len(w) <= 5 else min(max_dist, 2)
    pk = phonetic_key(w)
    best: tuple[float, str] | None = None
    for cand in vocab:
        c = cand.lower()
        if c == w:
            return cand
        if abs(len(c) - len(w)) > 3:
            continue
        d = min(edit_distance(w, c), edit_distance(_singular(w), _singular(c)))
        score = None
        if d <= allowed:
            score = d
        elif pk and pk == phonetic_key(c) and d <= allowed + 1 and len(w) >= 5:
            score = d + 0.5
        if score is not None and (best is None or score < best[0]):
            best = (score, cand)
    return best[1] if best else None


# --------------------------------------------------------------------------------------
# hallucination filter
# --------------------------------------------------------------------------------------

# never a command on their own: what Whisper emits for breaths, clicks and room noise
_ALWAYS_JUNK = {
    "you", "you you", "so", "uh", "um", "hmm", "mm", "mhm", "oh", "ah", "the", "and", "i", "a", "huh", "uh huh",
    "thanks for watching", "thank you for watching", "thanks for listening", "see you next time",
    "see you in the next video", "subscribe", "please subscribe", "like and subscribe", "i love it", "let's do it",
    "subtitles by the amara.org community", "www.mooji.org", "thank you so much for watching",
}
# real words people do say, but also classic silence hallucinations: kept only when the clip is loud and long enough
_CONTEXT_JUNK = {"thank you", "thanks", "thank you so much", "bye", "bye bye", "goodbye", "okay", "ok", "yeah", "i'm sorry", "hey", "hi"}
_BRACKETED = re.compile(r"^\s*[\[(*♪]+[^\])*♪]*[\])*♪]*\s*$")


def is_hallucination(text: str, *, audio_seconds: float = 0.0, rms: float = 1.0) -> bool:
    """True when ``text`` is almost certainly something Whisper invented on silence or noise.

    ``audio_seconds``/``rms`` describe the clip (rms of float audio in [-1, 1]); 0/1 mean unknown.
    """
    t = text.strip()
    if not t:
        return True
    if _BRACKETED.match(t) or "♪" in t:
        return True
    norm = re.sub(r"[^a-z' .]", "", t.lower()).strip(" .,!?")
    if not norm or re.search(r"amara\.org|subtitles by|transcribed by|captions? by", norm):
        return True
    norm = re.sub(r"[.,!?]", "", norm).strip()
    words = norm.split()
    if words and len(set(words)) == 1 and len(words) >= 3:  # "you you you you"
        return True
    if norm in _ALWAYS_JUNK:
        return True
    if norm in _CONTEXT_JUNK:
        return (0 < audio_seconds < 0.5) or rms < 0.02
    return False


# --------------------------------------------------------------------------------------
# post-correction (command context)
# --------------------------------------------------------------------------------------

_VERBS = (
    "open", "launch", "start", "close", "quit", "show", "switch", "go", "take", "set", "turn", "snap", "scroll", "search",
    "remind", "type", "press", "mute", "unmute", "lock", "minimize", "minimise", "maximize", "maximise", "refresh",
    "reload", "click", "find", "add", "create", "schedule", "play", "pause", "increase", "decrease", "lower", "raise",
    "select", "copy", "paste", "undo", "redo", "save", "read", "list", "visit", "navigate", "browse", "capture", "stop",
)
_PREFIX_WORDS = r"(?:(?:hey|hi|ok|okay|please|kindly|jarvis|can you|could you|would you|will you|and|then|also)[,\s]+)*"

# plain word-for-word confusions that are safe anywhere in command text
_PHRASE_FIXES: list[tuple[str, str]] = [
    (r"\bjar?vus\b|\bjervis\b|\bjarvas\b|\bjavis\b|\bjarves\b|\bjarvice\b|\bjarvis's\b", "jarvis"),
    (r"\byou\s*tube\b|\bu\s*tube\b|\byou\s+to\s+be\b|\byou\s+too\s+be\b|\byoutub\b", "youtube"),
    (r"\bget\s*hub\b|\bgit\s+hub\b|\bgit\s+hubb?\b", "github"),
    (r"\bg\s+mail\b|\bgee\s*mail\b|\bjee\s*mail\b", "gmail"),
    (r"\bwiki\s+pedia\b|\bwikipedia\b|\bwicky\s*pedia\b", "wikipedia"),
    (r"\blinked\s+in\b", "linkedin"),
    (r"\bwhat'?s\s+app\b|\bwhats\s+app\b|\bwhat\s+is\s+app\b", "whatsapp"),
    (r"\bstack\s*over\s*flow\b", "stack overflow"),
    (r"\b(open|go to|visit|launch|show|load)\s+read\s+it\b", r"\1 reddit"),
    (r"\bwhy\s*[- ]?\s*fi\b|\bwi\s+fi\b|\bwife\s*i\b|\bwi-fi\b|\by\s*fi\b|\bwhy\s*fy\b", "wifi"),
    (r"\bblue\s+tooth\b|\bbluetooth's\b", "bluetooth"),
    (r"\bscreen\s+shot(s?)\b", r"screenshot\1"),
    (r"\bwork\s+space(s?)\b", r"workspace\1"),
    (r"\bdesk\s+top\b", "desktop"),
    (r"\bnote\s+book\b", "notebook"),
    (r"\bremainders?\b", "reminder"),
    (r"\bminuets?\b", "minutes"),
    (r"\bminuit\b|\bminuts\b", "minutes"),
    (r"\bto\s+morrow\b|\btomorow\b|\btomorrows\b|\btommorow\b", "tomorrow"),
    (r"\bper\s+cent\b|\bpercentage\b|\bpercentile\b", "percent"),
    (r"\bun\s+mute\b|\bon\s*mute\b|\bunmeet\b|\bun\s+mood\b", "unmute"),
    (r"\bbright\s+ness\b|\bbrightnes\b|\bbrite\s*ness\b", "brightness"),
    (r"\bvolumn\b|\bvolum\b|\bvolumes\b(?=\s+(?:to|up|down|at))", "volume"),
    (r"\bcalender\b|\bcalandar\b|\bcalendars\b", "calendar"),
    (r"\bterminol\b|\bterminals\b|\bterminel\b|\btermanal\b", "terminal"),
    (r"\bbrouser\b|\bbrowse\s+her\b|\bbrows\s+er\b|\bbowser\b|\bbrowsers\b", "browser"),
    (r"\bfile\s+manger\b|\bfile\s+manager's\b|\bfile\s+managers\b", "file manager"),
    (r"\bscrawl\b|\bstroll\b|\bscroll's\b", "scroll"),
    (r"\bsnapped\b|\bsnaps\b|\bsnack\b(?=\s+(?:this|the|it|window|to))", "snap"),
    (r"\bfull\s*-?\s*screen\b", "fullscreen"),
    (r"\bdouble\s+you\s+double\s+you\s+double\s+you\b|\bw\s+w\s+w\b", "www"),
    (r"\bdot\s*calm\b|\bdot\s*come\b|\bdot\s*con\b|\bdot\s*comm\b|\bdotcom\b", "dot com"),
    (r"\bdot\s+o\s+r\s+g\b|\bdot\s+org\b", "dot org"),
    (r"\bdot\s+c\s+o\b", "dot co"),
    (r"\bdot\s+i\s+o\b", "dot io"),
    (r"\bdot\s+a\s+i\b", "dot ai"),
    (r"\bdot\s+d\s+e\s+v\b", "dot dev"),
    (r"\bdot\s+n\s+e\s+t\b", "dot net"),
    (r"\bp\.?\s?m\.?(?=\W|$)", "pm"),
    (r"\ba\.?\s?m\.?(?=\W|$)", "am"),
    (r"\bplay\s+list\b", "playlist"),
    (r"\bsettings'?\s+app\b", "settings"),
    (r"\bsetting\s+(?=app\b)", "settings "),
    (r"\bto\s+do\s+list\b", "to-do list"),
    (r"\bnotes\s+app\b", "notes"),
    (r"\bclick\s+on\s+link\b", "click link"),
    (r"\bcalculater\b|\bcalculators\b", "calculator"),
    (r"\bclocks\b(?=$)", "clock"),
    (r"\bspot\s+if\s*y\b|\bspotty\s+fy\b", "spotify"),
    (r"\bnet\s+flicks?\b|\bnet\s+flix\b", "netflix"),
    (r"\bface\s+book\b", "facebook"),
    (r"\binsta\s+gram\b", "instagram"),
    (r"\bchat\s+g\s*p\s*t\b|\bchat\s+gpt\b|\bchat\s+gbt\b", "chatgpt"),
    (r"\bduck\s+duck\s+go\b", "duckduckgo"),
    (r"\bpin\s+terest\b", "pinterest"),
    (r"\bflip\s+cart\b", "flipkart"),
    (r"\bgoogle\s+maps?\b|\bgoogle's\s+maps?\b", "google maps"),
    (r"\bsub\s+process\b", "subprocess"),
]
_PHRASE_RX = [(re.compile(p, re.I), r) for p, r in _PHRASE_FIXES]

_SHOPPING = (
    "milk", "bread", "eggs", "butter", "cheese", "rice", "sugar", "flour", "apples", "bananas", "coffee", "tea",
    "water", "juice", "salt", "pepper", "pasta", "chicken", "fish", "onions", "potatoes", "tomatoes", "cereal",
    "yogurt", "soap", "shampoo", "groceries", "vegetables", "fruit", "snacks", "diapers", "batteries", "tickets",
    "flowers", "gift", "present", "cake", "chocolate", "oil", "paper", "towels", "detergent", "toothpaste", "lemons",
)


def _is_command_like(text: str) -> bool:
    low = text.lower().strip()
    low = re.sub(rf"^{_PREFIX_WORDS}", "", low)
    first = low.split(" ", 1)[0] if low else ""
    if first in _VERBS or best_match(first, _VERBS, 1, 4):
        return True
    return bool(re.match(r"^(?:volume|brightness|workspace|desktop|louder|quieter|brighter|dimmer|what(?:'s| is)|how|tap\s+(?:this|the|it|that|window)|new\s+(?:tab|window|terminal|note|task)|next|previous)\b", low))


def _fix_first_verb(low: str) -> str:
    m = re.match(rf"^({_PREFIX_WORDS})(\w+)(\b.*)$", low)
    if not m:
        return low
    pre, word, rest = m.groups()
    fixed = {
        "opened": "open", "opens": "open", "opin": "open", "oppen": "open", "oping": "open", "opan": "open", "upen": "open",
        "closes": "close", "closed": "close", "clothes": "close", "clows": "close",
        "lunch": "launch", "lawnch": "launch", "launched": "launch",
        "shown": "show", "shaw": "show",
        "mood": "mute" if not rest.strip() else word, "moot": "mute" if not rest.strip() else word,
        "meat": "mute" if not rest.strip() else word,
        "loch": "lock", "lock's": "lock", "luck": "lock" if re.match(r"\s+(?:the\s+)?(?:screen|computer|pc|laptop)", rest) else word,
        "search's": "search", "surge": "search" if re.match(r"\s+(?:for|the)\b", rest) else word,
        "sir": "search" if re.match(r"\s+for\b", rest) else word,
        "scrawl": "scroll", "stroll": "scroll", "scrolled": "scroll", "scrolls": "scroll",
        "tap": "snap" if re.match(r"\s+(?:this|the|it|that|window|to|left|right)", rest) else word,
        "snapped": "snap", "snack": "snap" if re.match(r"\s+(?:this|the|it|window|to)", rest) else word,
        "typed": "type",
        "pressed": "press", "presses": "press",
        "remain": "remind" if re.match(r"\s+me\b", rest) else word,
        "reminded": "remind", "remind's": "remind",
        "minimized": "minimize", "maximized": "maximize", "minimised": "minimise", "maximised": "maximise",
        "refreshed": "refresh", "reloaded": "reload", "clicked": "click", "clique": "click" if re.match(r"\s+(?:on|link|the)", rest) else word,
    }.get(word, word)
    if fixed == word and len(word) >= 4 and word not in _VERBS:
        guess = best_match(word, _VERBS, 1, 4)
        # never "fix" real words that merely look like a verb ("starts", "opens up" are fine, "stand" is not "start")
        if guess and edit_distance(word, guess) == 1 and word[0] == guess[0] and re.match(r"\s+(?:the|my|a|an|up|to|for|this|that|me|all|everything|link|page|file|files|window|[a-z]+)\b", rest):
            fixed = guess
    return pre + fixed + rest


def _fix_numbers(low: str) -> str:
    # "4D", "four tea", "for tea" -> forty ; "nine tea" -> ninety ...
    low = re.sub(r"\b([2-9])\s?(?:d|t|tea|ty)\b(?!\w)", lambda m: str(int(m.group(1)) * 10), low)
    low = re.sub(r"\b(?:four|for|fore)\s+(?:tea|d|t)\b", "forty", low)
    low = re.sub(r"\b(?:fourty)\b", "forty", low)
    for unit, ten in (("two", "twenty"), ("three", "thirty"), ("five", "fifty"), ("six", "sixty"), ("seven", "seventy"), ("eight", "eighty"), ("nine", "ninety")):
        low = re.sub(rf"\b{unit}\s+(?:tea|d)\b", ten, low)
    low = re.sub(r"\bdirty\b(?=\s*(?:%|percent|$))", "thirty", low)
    return low


_AFTER_TARGET = r"(?:workspace|desktop|link|links|number|item|result|button|element|page|tab|window)"


def _fix_homophones(low: str) -> str:
    # number homophones after a numbered thing: "workspace to" -> "workspace two"
    hom = {"to": "two", "too": "two", "tu": "two", "for": "four", "fore": "four", "won": "one", "tree": "three", "free": "three", "ate": "eight", "fife": "five", "sex": "six", "sicks": "six", "nein": "nine"}
    low = re.sub(rf"\b({_AFTER_TARGET})\s+(to|too|tu|for|fore|won|tree|free|ate|fife|sex|sicks|nein)\s*$", lambda m: f"{m.group(1)} {hom[m.group(2)]}", low)
    low = re.sub(rf"\b(switch to|go to|show)\s+(workspace|desktop)\s+(to|too|for|won|tree|ate)\b", lambda m: f"{m.group(1)} {m.group(2)} {hom[m.group(3)]}", low)
    # durations: "in to minutes" -> "in two minutes", "in for hours" -> "in four hours"
    low = re.sub(r"\b(in|after|for|every|within)\s+(to|too|tu|for|fore|won|tree|free|ate)\s+(second|minute|hour|day|week)", lambda m: f"{m.group(1)} {hom[m.group(2)]} {m.group(3)}", low)
    low = re.sub(r"\b(in|after|for|every)\s+(?:a\s+)?(?:to|too)\s+(min|mins|hrs|hr)\b", lambda m: f"{m.group(1)} two {m.group(2)}", low)
    # "set volume too forty" -> "set volume to forty"
    low = re.sub(r"\b(volume|brightness|timer|alarm)\s+(too|two|tu)\s+(?=\d|\w*ty\b|ten\b|fifteen\b|half\b|max|full|min)", lambda m: f"{m.group(1)} to ", low)
    low = re.sub(r"\b(volume|brightness)\s+(?:a|at|on)\s+(?=\d|forty|thirty|twenty|fifty|sixty|seventy|eighty|ninety|ten|hundred)", lambda m: f"{m.group(1)} to ", low)
    # directions
    low = re.sub(r"\b(to|on)\s+the\s+(write|rite|wright|riot)\b", lambda m: f"{m.group(1)} the right", low)
    low = re.sub(r"\b(to|on)\s+the\s+(lift|loft|laughed|lefts)\b", lambda m: f"{m.group(1)} the left", low)
    low = re.sub(r"\bscroll\s+(?:done|don|dawn|doubt|town|dun)\b", "scroll down", low)
    low = re.sub(r"\bscroll\s+(?:op|app|upp)\b", "scroll up", low)
    low = re.sub(r"\b(scroll|go|jump)\s+to\s+(?:the\s+)?(?:bottom|buttom|bottoms|modem|madam|bottle|button|margin|botham)\b", r"\1 to the bottom", low)
    low = re.sub(r"\bgo\s+(?:bag|bak|beck|buck)\b", "go back", low)
    low = re.sub(r"\bgo\s+for\s+ward\b|\bgo\s+forwards?\b", "go forward", low)
    low = re.sub(r"\b(?:re\s+fresh|refresh\s+the\s+page's)\b", "refresh", low)
    low = re.sub(r"\bnew\s+tab's\b", "new tab", low)
    return low


def _fix_conjunctions(low: str) -> str:
    """STT hears 'and' as 'end'/'an' between two commands ('open files end terminal')."""
    low = re.sub(
        r"(?<=\w)\s+(?:end|an|ant)\s+(?=(?:open|launch|start|close|show|take|set|turn|snap|scroll|then|the|my|also|go|switch|mute|unmute|lock|search|play|click|press|refresh|reload|terminal|files|settings|browser|calendar|notes|clock|calculator|monitor|editor|media|images|camera|tasks|store|mail|weather|contacts)\b)",
        " and ", low)
    low = re.sub(r"\band\s+(?:and|end|an|in)\s+(?=the\b|my\b|open\b|launch\b|close\b|start\b|show\b|go\b)", "and then ", low)
    low = re.sub(r"\band\s+(?:den|than|ben)\b(?=\s+(?:open|close|launch|start|go|show|take|set|the|my))", "and then", low)
    low = re.sub(r"\b(?:and|end)\s+dan\b", "and then", low)
    return low


def _fix_notes(low: str) -> str:
    """'take a note by mill' -> 'take a note buy milk' (note/reminder/task bodies)."""
    low = re.sub(r"\b(take|make|write|jot|add)\s+a\s+(?:node|not|knot|nut|notes|nuts)\b", r"\1 a note", low)
    low = re.sub(r"\bnote\s+(?:tu|to)\s+self\b", "note to self", low)
    low = re.sub(r"\bremind\s+(?:may|my|me\s+too|ne)\b(?!\s+(?:app|list))", "remind me", low)
    low = re.sub(r"\bremind\s+me\s+(?:too|two|tu)\b", "remind me to", low)
    low = re.sub(r"\bremind\s+me\s+to\s+(?:too|to)\b", "remind me to", low)
    low = re.sub(r"\badd\s+(.+?)\s+too\s+(my\s+)", r"add \1 to \2", low)

    def shop(m: re.Match[str]) -> str:
        verb, tail = m.group(1), m.group(2)
        first, _, rest = tail.partition(" ")
        fixed = best_match(first, _SHOPPING, 1, 4) or first
        if verb == "by" and fixed == first and first not in _SHOPPING:
            return m.group(0)
        return f"buy {fixed}{' ' + rest if rest else ''}"

    # "by"/"bye"/"buy" before a shopping word, anywhere in the sentence
    low = re.sub(r"\b(by|bye|buy|bi)\s+((?:[a-z]+)(?:\s+[a-z]+){0,6})", lambda m: shop(m) if best_match(m.group(2).split()[0], _SHOPPING, 1, 4) else m.group(0), low)
    low = re.sub(r"\bnote\s+(?:buy|by)\s+", "note buy ", low)
    return low


_DOMAIN_TLDS = "com|org|net|io|co|ai|dev|app|edu|gov|in|uk|us|tv|me|xyz|info"


def _fix_domains(low: str) -> str:
    low = re.sub(rf"\bdot\s+(?:{_DOMAIN_TLDS})\b", lambda m: "." + m.group(0).split()[-1], low)
    low = re.sub(r"(?<=\w)\s+\.(?=" + _DOMAIN_TLDS + r"\b)", ".", low)
    low = re.sub(r"\bw\s*w\s*w\s*\.", "www.", low)
    low = re.sub(r"\bwww\s+dot\b", "www.", low)
    low = re.sub(r"\.\s+(?=[a-z0-9-]+\.[a-z]{2,}\b)", ".", low)
    low = re.sub(r"\s+slash\s+", "/", low)
    return low


def postcorrect(text: str, *, command: bool | None = None) -> str:
    """Repair known speech-recognition slips. ``command=None`` auto-detects command-like text.

    Dictation (command=False) is left alone except for hallucination clean-up, so what the user
    said to type is never rewritten behind their back.
    """
    t = re.sub(r"\s+", " ", text.strip())
    if not t:
        return ""
    if command is None:
        command = _is_command_like(t)
    if not command:
        return t
    low = t.lower()
    low = re.sub(r"[.!?]+$", "", low).strip()
    low = re.sub(r"\s+,", ",", low)
    for rx, rep in _PHRASE_RX:
        low = rx.sub(rep, low)
    low = _fix_first_verb(low)
    low = _fix_numbers(low)
    low = _fix_homophones(low)
    low = _fix_conjunctions(low)
    low = _fix_notes(low)
    low = _fix_domains(low)
    low = re.sub(r"\s+", " ", low).strip()
    return low


# --------------------------------------------------------------------------------------
# dictation formatting
# --------------------------------------------------------------------------------------

_SPOKEN_PUNCT: list[tuple[str, str]] = [
    (r"\bnew\s*paragraph\b", "\n\n"), (r"\b(?:new|next)\s*line\b", "\n"),
    (r"\bquestion\s+mark\b", "?"), (r"\bexclamation\s+(?:mark|point)\b", "!"),
    (r"\bfull\s+stop\b", "."), (r"\bsemi\s*-?\s*colon\b", ";"), (r"\bcolon\b", ":"),
    (r"\bellipsis\b|\bdot\s+dot\s+dot\b", "..."), (r"\bhyphen\b", "-"), (r"\bem\s+dash\b|\bdash\b", " - "),
    (r"\bopen\s+(?:paren|parenthesis|bracket)\b|\bleft\s+paren\b", "("), (r"\bclose\s+(?:paren|parenthesis|bracket)\b|\bright\s+paren\b", ")"),
    (r"\bat\s+sign\b", "@"), (r"\bhash\s*tag\b|\bhash\s+sign\b", "#"), (r"\bampersand\b", "&"), (r"\bpercent\s+sign\b", "%"),
    (r"\bdollar\s+sign\b", "$"), (r"\bplus\s+sign\b", "+"), (r"\bequals\s+sign\b", "="), (r"\bforward\s+slash\b", "/"),
    (r"\bunderscore\b", "_"), (r"\basterisk\b", "*"), (r"\bsmiley(?:\s+face)?\b", ":)"),
]
# "a comma", "the trial period": the word is meant literally after these
_LITERAL_BEFORE = {"a", "an", "the", "this", "that", "one", "each", "every", "time", "over", "long", "short", "trial",
                   "grace", "of", "my", "your", "first", "last", "same", "next", "waiting", "cooling", "probation"}


def _spoken_mark(t: str, word_rx: str, mark: str) -> str:
    """Replace a spoken punctuation word unless the preceding word makes it literal."""
    rx = re.compile(rf"(?:\b([\w']+)(\s+))?[,.]?\s*\b{word_rx}[,.]?", re.I)

    def rep(m: re.Match[str]) -> str:
        prev = m.group(1)
        if prev and prev.lower() in _LITERAL_BEFORE:
            return m.group(0)
        return (prev or "") + "\u0000" + mark + "\u0000"

    return rx.sub(rep, t)

_PROPER = {
    "i": "I", "i'm": "I'm", "i'll": "I'll", "i've": "I've", "i'd": "I'd", "ill": "ill",
    "monday": "Monday", "tuesday": "Tuesday", "wednesday": "Wednesday", "thursday": "Thursday", "friday": "Friday",
    "saturday": "Saturday", "sunday": "Sunday", "january": "January", "february": "February", "april": "April",
    "june": "June", "july": "July", "august": "August", "september": "September", "october": "October",
    "november": "November", "december": "December",
    "google": "Google", "youtube": "YouTube", "github": "GitHub", "gitlab": "GitLab", "linux": "Linux", "ubuntu": "Ubuntu",
    "python": "Python", "javascript": "JavaScript", "typescript": "TypeScript", "wikipedia": "Wikipedia", "gmail": "Gmail",
    "linkedin": "LinkedIn", "facebook": "Facebook", "instagram": "Instagram", "whatsapp": "WhatsApp", "netflix": "Netflix",
    "spotify": "Spotify", "amazon": "Amazon", "twitter": "Twitter", "reddit": "Reddit", "chatgpt": "ChatGPT", "claude": "Claude",
    "wifi": "Wi-Fi", "bluetooth": "Bluetooth", "android": "Android", "iphone": "iPhone", "windows": "Windows", "microsoft": "Microsoft",
    "jarvis": "Jarvis", "bloo": "Bloo", "english": "English", "india": "India", "america": "America",
    "usb": "USB", "cpu": "CPU", "gpu": "GPU", "ram": "RAM", "pdf": "PDF", "html": "HTML", "css": "CSS", "api": "API", "url": "URL",
    "ssh": "SSH", "dns": "DNS", "http": "HTTP", "https": "HTTPS", "json": "JSON", "sql": "SQL", "ai": "AI", "ok": "OK",
}


def format_dictation(text: str, *, capitalize: bool = True) -> str:
    """Turn dictated speech into typed text: spoken punctuation, spacing, capitals, proper nouns."""
    t = text.strip()
    if not t:
        return ""
    # spoken punctuation, tolerant of Whisper adding its own commas around the word
    for pat, rep in _SPOKEN_PUNCT:
        t = re.sub(rf"[,.]?\s*{pat}[,.]?", lambda m, r=rep: r if r.startswith(("\n", " ")) else "\u0000" + r + "\u0000", t, flags=re.I)
    t = _spoken_mark(t, r"comma\b", ",")
    t = _spoken_mark(t, r"period\b(?!\s+(?:of|in|when|between|from|piece|drama|costs?)\b)", ".")
    t = re.sub(r"\b(open|begin|start)\s+quote\b[,.]?\s*", "\u0001\"", t, flags=re.I)
    t = re.sub(r"[,.]?\s*\b(close|end|unquote)\s+quote\b[,.]?|[,.]?\s*\bunquote\b", "\"\u0002", t, flags=re.I)
    t = re.sub(r"\bquote\b(?=\s+\w)", "\u0001\"", t, flags=re.I) if "\u0001" not in t and re.search(r"\bquote\b.*\bquote\b", t, re.I) else t
    t = re.sub(r"\u0000[ \t]*", "\u0000", t)
    # domains / emails
    t = re.sub(r"\b([\w.+-]+)\s+at\s+([\w-]+)\s+dot\s+(" + _DOMAIN_TLDS + r")\b", r"\1@\2.\3", t, flags=re.I)
    t = re.sub(r"\b([\w-]+)\s+dot\s+(" + _DOMAIN_TLDS + r")\b", r"\1.\2", t, flags=re.I)
    # tidy spacing around punctuation
    t = t.replace("\u0001", " ").replace("\u0002", " ")
    t = re.sub(r"[ \t]*\u0000[ \t]*([.,?!;:)])[ \t]*\u0000[ \t]*", lambda m: m.group(1) + " ", t)
    t = re.sub(r"[ \t]*\u0000[ \t]*([(@#$%&*+=_/-])[ \t]*\u0000[ \t]*", lambda m: " " + m.group(1) if m.group(1) == "(" else m.group(1), t)
    t = t.replace("\u0000", "")
    t = re.sub(r"\s+([.,?!;:)])", r"\1", t)
    t = re.sub(r"([(])\s+", r"\1", t)
    t = re.sub(r"([.,?!;:])(?=[A-Za-z])", r"\1 ", t) if "@" not in t and "www." not in t and not re.search(r"\w\.\w{2,4}\b", t) else t
    t = re.sub(r"\s*\n\s*", lambda m: m.group(0).strip(" ") if "\n" in m.group(0) else " ", t)
    t = re.sub(r"[ \t]{2,}", " ", t).strip()
    t = re.sub(r"([.!?])\1+", r"\1", t) if not t.endswith("...") else t
    t = re.sub(r"([,;:])\.", r"\1", t)
    t = re.sub(r"\.\s*,", ".", t)
    # proper nouns / "I"
    def proper(m: re.Match[str]) -> str:
        w = m.group(0)
        return _PROPER.get(w.lower(), w) if w.lower() in _PROPER and not (w.lower() == "ill") else w

    t = re.sub(r"(?<![@\w.])[A-Za-z][A-Za-z']*(?![@\w]|\.\w)", proper, t)
    if capitalize:
        t = re.sub(r"(^|[.!?]\s+|\n\s*)([a-z])", lambda m: m.group(1) + m.group(2).upper(), t)
        # lowercase 'it's' etc. stay; ensure a lone trailing sentence ends with punctuation only if it had some
    return t


# --------------------------------------------------------------------------------------
# vocabulary-biased decoding
# --------------------------------------------------------------------------------------

_BASE_PHRASES = (
    "Open files, terminal, settings, calendar, notes, tasks, browser, system monitor, code editor, media player. "
    "Set volume to forty percent. Mute. Unmute. Brightness up. Scroll down. Scroll up. Go back. Refresh the page. "
    "Click link two. Snap this window to the left. Switch to workspace two. Remind me to stretch in ten minutes. "
    "Take a note: buy milk. Go to youtube dot com. Search for linux. Lock the screen."
)
_cache: dict[str, tuple[float, str]] = {}


def _db_titles(db_path: Path | None, limit: int = 12) -> list[str]:
    if db_path is None or not Path(db_path).exists():
        return []
    out: list[str] = []
    try:
        con = sqlite3.connect(f"file:{db_path}?mode=ro", uri=True, timeout=0.2)
        try:
            for sql in (
                "SELECT name FROM os_contacts ORDER BY favorite DESC, name LIMIT ?",
                "SELECT title FROM os_notes ORDER BY updated_at DESC LIMIT ?",
            ):
                try:
                    out.extend(r[0] for r in con.execute(sql, (limit,)) if r[0])
                except sqlite3.Error:
                    continue
        finally:
            con.close()
    except sqlite3.Error:
        return []
    return [re.sub(r"\s+", " ", t).strip()[:40] for t in out if t and len(t) > 2]


def installed_app_names(limit: int = 12) -> list[str]:
    """Display names of desktop applications (cheap: reads .desktop file names only)."""
    names: list[str] = []
    for d in ("/usr/share/applications", str(Path.home() / ".local/share/applications")):
        try:
            for p in sorted(Path(d).glob("*.desktop"))[:200]:
                stem = p.stem.split(".")[-1].replace("-", " ")
                if 3 <= len(stem) <= 20 and stem.isascii():
                    names.append(stem)
        except OSError:
            continue
    seen: list[str] = []
    for n in names:
        if n.lower() not in (s.lower() for s in seen):
            seen.append(n)
    return seen[:limit]


def command_vocabulary() -> list[str]:
    """Single words the command grammar knows (apps, sites, verbs): the fuzzy-matching dictionary."""
    from brain.orchestrator import intents as I  # noqa: N812 - lazy to avoid an import cycle

    words: set[str] = set(_VERBS)
    for names in I.APP_NAMES.values():
        for n in names:
            words.update(n.split())
    for s in I.SITES:
        words.update(s.split())
    return sorted(w for w in words if len(w) >= 3)


def build_vocab_prompt(db_path: Path | None = None, *, max_chars: int = 560, ttl: float = 60.0) -> str:
    """Whisper ``initial_prompt`` biased to this user's apps, sites, contacts and note titles."""
    key = str(db_path)
    hit = _cache.get(key)
    now = time.monotonic()
    if hit and now - hit[0] < ttl:
        return hit[1]
    extra: list[str] = []
    try:
        from brain.orchestrator import intents as I  # noqa: N812

        extra += [names[0] for names in I.APP_NAMES.values() if names[0] not in _BASE_PHRASES.lower()][:14]
        extra += [s for s in I.SITES if len(s) > 3][:10]
    except Exception:  # prompt biasing must never break transcription
        pass
    extra += _db_titles(db_path)
    extra += installed_app_names(6)
    uniq: list[str] = []
    for e in extra:
        if e.lower() not in (u.lower() for u in uniq) and e.lower() not in _BASE_PHRASES.lower():
            uniq.append(e)
    prompt = _BASE_PHRASES
    if uniq:
        tail = " Names: " + ", ".join(uniq) + "."
        prompt = (_BASE_PHRASES + tail)[:max_chars].rsplit(",", 1)[0] + "." if len(_BASE_PHRASES + tail) > max_chars else _BASE_PHRASES + tail
    _cache[key] = (now, prompt)
    return prompt


# --------------------------------------------------------------------------------------
# one entry point for the voice pipeline
# --------------------------------------------------------------------------------------

_DICTATION_RX = re.compile(
    r"^\s*(?:(?:hey|ok|okay)[,\s]+)?(?:jarvis[,.\s]+)?(?:please\s+)?(?:(?:can|could|would)\s+you\s+)?"
    r"(type|dictate|write\s+down|enter\s+the\s+text)\b\s*(?:the\s+following\s*)?[:,.-]?\s+(.+)$",
    re.I | re.S,
)
_FREE_TEXT_COMMAND = re.compile(r"^(?:take|make|write|jot|add|create|new)\s+(?:a\s+)?(?:note|task|to-?do|reminder)\b|^remind\b|^note\b|^schedule\b", re.I)


def correct_transcript(text: str, *, audio_seconds: float = 0.0, rms: float = 1.0) -> tuple[str, str]:
    """Clean one raw transcript. Returns ``(text, kind)``.

    kind: ``empty`` (hallucination, drop it), ``dictation`` (``type <formatted text>``),
    ``command`` (post-corrected, lower-case) or ``free`` (a question/request for the LLM, left as heard).
    """
    t = re.sub(r"\s+", " ", text.strip())
    if is_hallucination(t, audio_seconds=audio_seconds, rms=rms):
        return "", "empty"
    m = _DICTATION_RX.match(t)
    if m:
        body = format_dictation(m.group(2).strip())
        return (f"type {body}", "dictation") if body else ("", "empty")
    if _is_command_like(t):
        fixed = postcorrect(t, command=True)
        return (fixed[:1].upper() + fixed[1:], "command") if fixed else ("", "empty")
    return t, "free"


def wants_free_text(text: str) -> bool:
    """Commands whose words are user content (note/task/reminder bodies): worth the accurate re-transcription."""
    low = re.sub(rf"^{_PREFIX_WORDS}", "", text.lower().strip())
    return bool(_FREE_TEXT_COMMAND.match(low))
