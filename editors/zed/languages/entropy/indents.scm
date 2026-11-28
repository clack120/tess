(declaration_block (block_open) @start "end" @end) @indent
(control_block (block_open) @start "end" @end) @indent
(else_branch "else" @outdent)
(case_branch (block_open) @start) @indent
(default_branch (block_open) @start) @indent
(square_list "[" @start "]" @end) @indent
(parenthesized "(" @start ")" @end) @indent
(parameters "(" @start ")" @end) @indent
