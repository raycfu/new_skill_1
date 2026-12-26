from datetime import date, timedelta

from ultron.feedback import FeedbackLog, parse_feedback
from ultron.memory import Brain, route
from ultron.nag import TaskBook, parse_done, parse_drop


def test_routing_to_departments():
    assert route("what should my next YouTube video be?") == ["content"]
    assert route("which clients haven't followed up on their proposal?")[0] == "clients"
    assert route("how much revenue did we make on Stripe last month?")[0] == "money"
    assert route("who on my team is doing the editing?")[0] in {"team", "content"}
    assert route("did I go to the gym this week?") == ["personal"]


def test_remember_and_search_stay_in_department(tmp_path):
    b = Brain(tmp_path)
    assert b.remember("My best video this month was the Claude Code tutorial with 80k views") == "content"
    assert b.remember("Acme Corp still owes us $4,000 for the October invoice") in {"money", "clients"}
    hits = b.search("what should my next youtube video be", ["content"])
    assert hits and all(h.department == "content" for h in hits)
    assert "tutorial" in hits[0].text


def test_import_text_sorts_paragraphs(tmp_path):
    b = Brain(tmp_path)
    counts = b.import_text("# Notes\n\nOur YouTube channel grew 2k subscribers.\n\nStripe revenue was $12k in November.\n\nMia is our editor and she is hiring a contractor.")
    assert counts["content"] >= 1 and counts["money"] >= 1 and sum(counts.values()) == 3


def test_nag_list_after_three_days(tmp_path):
    book = TaskBook(tmp_path / "t.json")
    d0 = date(2026, 12, 18)
    book.add("make the thumbnail for the next video", d0)
    book.add("Make the thumbnail for the next video.", d0)  # duplicate
    assert len(book.open()) == 1
    assert book.nag_list(d0 + timedelta(days=1)) == []
    assert [t.text for t in book.nag_list(d0 + timedelta(days=2))] == ["make the thumbnail for the next video"]
    # still there every morning until it's done
    assert book.nag_list(d0 + timedelta(days=5))
    book.close(parse_done("I finally made the thumbnail"), "done", d0 + timedelta(days=5))
    assert book.nag_list(d0 + timedelta(days=6)) == []


def test_drop_phrases(tmp_path):
    book = TaskBook(tmp_path / "t.json")
    book.add("go to the gym at six", date(2026, 12, 1))
    assert parse_drop("stop nagging me about the gym") == "the gym"
    assert book.close(parse_drop("drop the gym thing"), "dropped", date(2026, 12, 2)).status == "dropped"


def test_feedback_parsing():
    assert parse_feedback("that answer was good") == ("good", "")
    assert parse_feedback("That was wrong, my editor is Mia not Max") == ("wrong", "my editor is Mia not Max")
    assert parse_feedback("good answer") == ("good", "")
    assert parse_feedback("what's a good answer to this email?") is None


def test_feedback_lessons(tmp_path):
    log = FeedbackLog(tmp_path / "f.jsonl")
    log.record("wrong", "who is my editor?", "Max is your editor.", "my editor is Mia")
    log.record("good", "what should my next video be?", "A tutorial.", "")
    lessons = log.lessons("who edits my videos, my editor?")
    assert "WRONG" in lessons[0] and "Mia" in lessons[0]
    assert log.counts() == {"good": 1, "wrong": 1}
