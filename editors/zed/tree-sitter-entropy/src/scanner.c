#include <tree_sitter/parser.h>

#include "color_data.h"

enum Token { COLOR, COMMENT };

void *tree_sitter_entropy_external_scanner_create(void) { return NULL; }
void tree_sitter_entropy_external_scanner_destroy(void *payload) {}
unsigned tree_sitter_entropy_external_scanner_serialize(void *payload, char *buffer) { return 0; }
void tree_sitter_entropy_external_scanner_deserialize(void *payload, const char *buffer, unsigned length) {}

static bool word_character(int32_t ch) {
  if (ch == '_' || (ch >= '0' && ch <= '9')) return true;
  unsigned lo = 0;
  unsigned hi = sizeof(letter_ranges) / sizeof(letter_ranges[0]);
  while (lo < hi) {
    unsigned mid = (lo + hi) / 2;
    if (ch < letter_ranges[mid][0]) hi = mid;
    else if (ch > letter_ranges[mid][1]) lo = mid + 1;
    else return true;
  }
  return false;
}

static bool named_color(const int32_t *word, unsigned length) {
  for (unsigned i = 0; i < sizeof(color_names) / sizeof(color_names[0]); i++) {
    const int32_t *name = color_names[i];
    unsigned j = 0;
    while (j < length && name[j] == word[j]) j++;
    if (j == length && name[j] == 0) return true;
  }
  return false;
}

bool tree_sitter_entropy_external_scanner_scan(void *payload, TSLexer *lexer, const bool *valid) {
  while (lexer->lookahead == ' ' || lexer->lookahead == '\t') lexer->advance(lexer, true);
  if (lexer->lookahead != '#') return false;
  lexer->advance(lexer, false);
  int32_t word[MAX_COLOR_NAME];
  unsigned length = 0;
  bool hex = true;
  while (word_character(lexer->lookahead)) {
    int32_t ch = lexer->lookahead;
    if (ch >= 'A' && ch <= 'Z') ch += 'a' - 'A';
    hex = hex && ((ch >= '0' && ch <= '9') || (ch >= 'a' && ch <= 'f'));
    if (length < MAX_COLOR_NAME) word[length] = ch;
    if (length <= MAX_COLOR_NAME) length++;
    lexer->advance(lexer, false);
  }
  if (length && (hex || (length <= MAX_COLOR_NAME && named_color(word, length)))) {
    if (!valid[COLOR]) return false;
    lexer->mark_end(lexer);
    lexer->result_symbol = COLOR;
    return true;
  }
  if (!valid[COMMENT]) return false;
  while (!lexer->eof(lexer) && lexer->lookahead != '\n' && lexer->lookahead != '\r' &&
         lexer->lookahead != 0x2028 && lexer->lookahead != 0x2029) {
    lexer->advance(lexer, false);
  }
  lexer->mark_end(lexer);
  lexer->result_symbol = COMMENT;
  return true;
}
