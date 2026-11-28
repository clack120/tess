// An editor grammar. The Entropy parser validates commands and types.
const body = $ => seq(repeat(choice($._line_break, $._item)), optional($._statement));

export default grammar({
  name: 'entropy',
  word: $ => $.identifier,
  extras: $ => [/[ \t\f\v]+/, $.comment],
  externals: $ => [$.color, $.comment],

  rules: {
    source_file: $ => body($),
    _line_break: _ => /\r\n|[\n\r]/,
    _item: $ => choice($.declaration_block, $.control_block, $.switch_block, seq($._statement, $._line_break)),
    _statement: $ => choice($.variable_declaration, $.statement),

    declaration_block: $ => seq(
      choice(
        'project',
        seq(choice('scene', 'object', 'text'), field('name', $.string)),
        seq('table', field('name', $.identifier), repeat($._atom)),
        seq('function', field('name', $.identifier), $.parameters, repeat($._atom)),
        seq('when', field('name', $.event), repeat($._atom)),
      ),
      $.block_open, body($), 'end',
    ),
    parameters: $ => seq('(', repeat(choice($.parameter, ',', $._line_break)), ')'),
    parameter: $ => seq(field('name', $.identifier), optional('?')),
    event: _ => choice('start', 'scene', 'click', 'stage', 'key', 'signal', 'cloned'),

    control_block: $ => seq(
      choice(
        seq(choice('if', 'for', 'while', 'until', 'repeat'), repeat1($._atom)),
        'forever',
      ),
      $.block_open, body($), optional($.else_branch), 'end',
    ),
    else_branch: $ => seq('else', $.block_open, body($)),
    switch_block: $ => seq(
      'switch', repeat1($._atom), $.block_open, repeat($._line_break),
      repeat($.case_branch), optional($.default_branch), 'end',
    ),
    case_branch: $ => seq('case', repeat1($._atom), $.block_open, body($)),
    default_branch: $ => seq('default', $.block_open, body($)),
    block_open: _ => choice(':', 'then', 'do'),

    variable_declaration: $ => prec.right(seq(
      optional($.storage_modifier), choice('var', 'list'), field('name', $.identifier), repeat($._atom),
    )),
    storage_modifier: _ => choice('shared', 'realtime', 'store'),
    statement: $ => prec.right(repeat1($._atom)),
    _atom: $ => choice(
      $.call, $.identifier, $.string, $.number, $.color, $.parenthesized,
      $.square_list, $.operator, ',', '?',
    ),
    call: $ => prec.right(1, seq(field('function', $.identifier), $.parenthesized)),
    parenthesized: $ => seq('(', repeat(choice($._line_break, $._atom)), ')'),
    square_list: $ => seq('[', repeat(choice($._line_break, $._atom)), ']'),

    identifier: _ => /[\p{L}_][\p{L}0-9_]*/,
    number: _ => /[0-9]+(?:\.[0-9]+)?/,
    string: _ => /"(?:[^"\\\r\n\u2028\u2029]|\\[^\u0000])*"/,
    operator: _ => choice('**=', '+=', '-=', '*=', '/=', '%=', '==', '!=', '<=', '>=',
      '**', '//', '+', '-', '*', '/', '%', '=', '<', '>'),
  },
});
