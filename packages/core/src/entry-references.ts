// Block parameters that hold the ID of a variable, list, signal, scene, object, table,
// function local, picture or sound. Both the compiler and the decompiler read this table:
// the general block form writes such a parameter as a name and the compiler looks the ID up again.
// The slots are the entries of Entry's block menus that choose one of these.

export type ReferenceKind =
  | 'variable' | 'list' | 'message' | 'scene' | 'object' | 'table' | 'funcLocal' | 'picture' | 'sound';

const slots: Record<string, Array<[number, ReferenceKind]>> = {
  sound_something_second_wait_with_block: [[0, 'sound']],
  sound_something_second_with_block: [[0, 'sound']],
  sound_something_wait_with_block: [[0, 'sound']],
  sound_something_with_block: [[0, 'sound']],
  sound_from_to_and_wait: [[0, 'sound']],
  sound_from_to: [[0, 'sound']],
  play_bgm: [[0, 'sound']],
  add_value_to_list: [[1, 'list']],
  append_row_to_table: [[0, 'table']],
  calc_values_from_table: [[0, 'table']],
  change_to_nth_shape: [[0, 'picture']],
  change_to_some_shape: [[0, 'picture']],
  change_value_list_index: [[0, 'list']],
  change_variable: [[0, 'variable']],
  check_block_execution: [[0, 'object']],
  check_object_property: [[0, 'object']],
  coordinate_object: [[1, 'object']],
  create_clone: [[0, 'object']],
  delete_row_from_table: [[0, 'table']],
  distance_something: [[1, 'object']],
  get_block_count: [[0, 'object']],
  get_coefficient: [[0, 'table']],
  get_func_variable: [[0, 'funcLocal']],
  get_pictures: [[0, 'picture']],
  get_sound_duration: [[1, 'sound']],
  get_sounds: [[0, 'sound']],
  get_table_count: [[0, 'table']],
  get_value_from_cell: [[0, 'table']],
  get_value_from_last_row: [[0, 'table']],
  get_value_from_table: [[0, 'table']],
  get_value_v_lookup: [[0, 'table']],
  get_variable: [[0, 'variable']],
  hide_list: [[0, 'list']],
  hide_variable: [[0, 'variable']],
  insert_row_to_table: [[0, 'table']],
  insert_value_to_list: [[1, 'list']],
  is_included_in_list: [[1, 'list']],
  length_of_list: [[1, 'list']],
  locate: [[0, 'object']],
  locate_object_time: [[1, 'object']],
  message_cast: [[0, 'message']],
  message_cast_wait: [[0, 'message']],
  open_table: [[0, 'table']],
  open_table_chart: [[0, 'table']],
  open_table_wait: [[0, 'table']],
  reach_something: [[1, 'object']],
  remove_value_from_list: [[1, 'list']],
  save_current_table: [[0, 'table']],
  see_angle_object: [[0, 'object']],
  see_direction: [[0, 'object']],
  set_func_variable: [[0, 'funcLocal']],
  set_object_order: [[0, 'object']],
  set_value_from_cell: [[0, 'table']],
  set_value_from_table: [[0, 'table']],
  set_variable: [[0, 'variable']],
  show_list: [[0, 'list']],
  show_variable: [[0, 'variable']],
  sound_something: [[0, 'sound']],
  sound_something_second: [[0, 'sound']],
  sound_something_second_wait: [[0, 'sound']],
  sound_something_wait: [[0, 'sound']],
  start_scene: [[0, 'scene']],
  switch_scope: [[0, 'object']],
  text_read: [[0, 'object']],
  value_of_index_from_list: [[1, 'list']],
  when_message_cast: [[1, 'message']],
};

export const REFERENCE_SLOTS: Readonly<Record<string, ReadonlyArray<readonly [number, ReferenceKind]>>> = slots;

export function referenceKind(type: string, index: number): ReferenceKind | null {
  const found = Object.hasOwn(slots, type) ? slots[type]!.find(([slot]) => slot === index) : undefined;
  return found ? found[1] : null;
}
