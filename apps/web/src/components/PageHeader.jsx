import { Box, Typography } from '@mui/material';

export function PageHeader({ title, description, action }) {
  return (
    <Box
      sx={{
        mb: 3,
        display: 'flex',
        gap: 2,
        alignItems: 'flex-start',
        justifyContent: 'space-between',
        flexWrap: 'wrap'
      }}
    >
      <Box>
        <Typography variant="h4" fontWeight={800} gutterBottom>
          {title}
        </Typography>
        {description && <Typography color="text.secondary">{description}</Typography>}
      </Box>
      {action}
    </Box>
  );
}
