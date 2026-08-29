import { describe, expect, it } from 'vitest'
import de from '../locales/de.js'
import es from '../locales/es.js'
import fr from '../locales/fr.js'
import italian from '../locales/it.js'
import pt from '../locales/pt.js'
import ptBR from '../locales/pt-BR.js'
import pl from '../locales/pl.js'
import tr from '../locales/tr.js'
import ru from '../locales/ru.js'
import zh from '../locales/zh.js'
import ko from '../locales/ko.js'
import hi from '../locales/hi.js'

const keys = [
  'Work', 'Warm-up settings', 'Work settings', 'Fixed weight',
  '% of e1RM', '% of work-set', 'Load', 'Percent',
]

const locales = { de, es, fr, it: italian, pt, 'pt-BR': ptBR, pl, tr, ru, zh, ko, hi }

describe('phase-settings translations', () => {
  it('covers every supported non-English locale', () => {
    for (const [locale, dictionary] of Object.entries(locales)) {
      for (const key of keys) expect(dictionary[key], `${locale}: ${key}`).toBeTruthy()
    }
  })
})