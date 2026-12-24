idf_component_register(SRCS "probe.c" INCLUDE_DIRS "." REQUIRES microlink nvs_flash)
# Keep ESP assertions in the component without leaking the build directory.
idf_component_get_property(ml_target microlink COMPONENT_LIB)
idf_component_get_property(ml_dir microlink COMPONENT_DIR)
target_compile_options(${ml_target} PRIVATE "-ffile-prefix-map=${ml_dir}/=")
target_compile_options(${COMPONENT_LIB} PRIVATE "-ffile-prefix-map=${CMAKE_CURRENT_SOURCE_DIR}/=")
