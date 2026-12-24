idf_component_register(SRCS "shrimp_tailnet.c" REQUIRES microlink EMBED_TXTFILES "LICENSES.txt")
target_compile_options(${COMPONENT_LIB} PRIVATE -Werror "-ffile-prefix-map=${CMAKE_CURRENT_SOURCE_DIR}/=")
