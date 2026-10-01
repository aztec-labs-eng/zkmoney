do $$
declare
  present_count integer;
  verified_count integer;
begin
  select count(*) into present_count from "user"
  where "id" in (
    'pNEDmsJpW953UjZFpwvdLVa75G3E1q8p', 'Z4eJxcW44YKA6rcWkNFodprOgZV309Up',
    '1fRaM1WHbzmibmfXyUzKYTb3ZeIq84P6', '8q0LJohgoXbzhcFNXfV1V3Bp9hs2TnRX',
    '0rtMZaqzS5K3rCOyMXaC7XE7ovE2dqzE', 'mSt1GCynFR2i9sscKhVNb8zQG31Em31U'
  );

  if present_count <> 0 then
    if present_count <> 6 then
      raise exception 'campaign handle reconciliation: expected all six users';
    end if;

    with pairs(stale_id, active_id, tag) as (
      values
        ('pNEDmsJpW953UjZFpwvdLVa75G3E1q8p', 'Z4eJxcW44YKA6rcWkNFodprOgZV309Up', 'graham'),
        ('1fRaM1WHbzmibmfXyUzKYTb3ZeIq84P6', '8q0LJohgoXbzhcFNXfV1V3Bp9hs2TnRX', 'randyquaye'),
        ('0rtMZaqzS5K3rCOyMXaC7XE7ovE2dqzE', 'mSt1GCynFR2i9sscKhVNb8zQG31Em31U', 'spypsy')
    )
    select count(*) into verified_count
    from pairs p
    join "user" stale on stale."id" = p.stale_id
    join "user" active on active."id" = p.active_id
    where (stale."handle" = p.tag or stale."handle" is null)
      and stale."reserved_at" is null
      and stale."reservation_ends_at" is null
      and stale."tag_claimed_at" is null
      and active."handle" = p.tag
      and active."reserved_at" is not null
      and (
        (p.tag = 'spypsy' and active."reservation_ends_at" > current_timestamp)
        or (p.tag <> 'spypsy' and active."tag_claimed_at" is not null)
      );
    if verified_count <> 3 then
      raise exception 'campaign handle reconciliation: ownership evidence changed';
    end if;

    update "user" set "handle" = null
    where "id" in (
      'pNEDmsJpW953UjZFpwvdLVa75G3E1q8p',
      '1fRaM1WHbzmibmfXyUzKYTb3ZeIq84P6',
      '0rtMZaqzS5K3rCOyMXaC7XE7ovE2dqzE'
    );
  end if;
end $$;

create unique index "user_handle_ci_uq" on "user" (lower("handle")) where "handle" is not null;
