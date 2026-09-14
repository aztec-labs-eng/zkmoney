# The tier module call is `app_tier`; it was `backend_tier`, and both tiers' state holds every
# resource under the old prefix. Delete once staging and prod have each applied past the rename.

moved {
  from = module.backend_tier
  to   = module.app_tier
}
