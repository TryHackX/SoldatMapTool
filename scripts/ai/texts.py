"""Finished English sentences that the interface shows later in the language of the owner.

It finds them again by their words in languages/en.json, so they are taken from there and not written here.
"""
import json
import os

ENGLISH = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..', 'languages', 'en.json')


def in_english(key, **values):
    with open(ENGLISH, encoding='utf-8') as file:
        text = json.load(file)['texts'][key]
    for name, value in values.items():
        text = text.replace('{%s}' % name, str(value))
    return text
