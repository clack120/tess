(declaration_block
  ["scene" "object" "text" "table" "function" "when"] @context
  name: (_) @name) @item

(variable_declaration
  ["var" "list"] @context
  name: (identifier) @name) @item
