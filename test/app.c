// Tiny test workload: "crash" exits with an error, anything else runs until stopped.
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>
static void quit(int s) { (void)s; _exit(0); }
int main(int argc, char **argv) {
  if (argc > 1 && !strcmp(argv[1], "crash")) { puts("boom: cannot start"); return 3; }
  signal(SIGTERM, quit);
  for (;;) pause();
}
