// Calls the prover's entry point from the command line, as the app does through the framework.
#include "zkm_prover.h"
#include <stdio.h>
#include <stdlib.h>

int main(int argc, char** argv)
{
    if (argc != 5) {
        fprintf(stderr, "usage: prove <inputs> <out dir> <crs dir> <low memory: 0|1>\n");
        return 2;
    }
    char err[1024] = { 0 };
    int rc = ZKM_PROVE(argv[1], argv[2], argv[3], atoi(argv[4]), err, sizeof err);
    if (rc != 0) {
        fprintf(stderr, "%s\n", err);
    }
    return rc;
}
